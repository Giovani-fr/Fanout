import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { encrypt, getAdapter, PlatformError, prisma } from "@fanout/core";
import { appUrl } from "@/lib/app-url";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "fanout_oauth_state";

function back(message: string, kind: "error" | "connected") {
  const res = NextResponse.redirect(appUrl(`/accounts?${kind}=${encodeURIComponent(message)}`));
  res.cookies.delete({ name: STATE_COOKIE, path: "/api/oauth" });
  return res;
}

function sameState(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const expected = req.cookies.get(STATE_COOKIE)?.value;
  const state = params.get("state");

  if (!expected || !state || !sameState(expected, state)) {
    return back("Invalid login state. Start the connection again.", "error");
  }
  if (params.get("error")) {
    return back(
      params.get("error") === "access_denied" ? "Access was denied on the Google screen." : `Google returned: ${params.get("error")}`,
      "error",
    );
  }
  const code = params.get("code");
  if (!code) return back("Google did not send an authorization code.", "error");

  try {
    const account = await getAdapter("YOUTUBE").connect(code);

    const existing = await prisma.platformAccount.findUnique({
      where: { platform_externalId: { platform: "YOUTUBE", externalId: account.externalId } },
    });
    // Google may omit the refresh token on reconnect; keep the old one in that case.
    const refreshTokenEnc = account.refreshToken ? encrypt(account.refreshToken) : (existing?.refreshTokenEnc ?? null);
    if (!refreshTokenEnc) {
      return back("Google did not provide a refresh token. Remove the app at myaccount.google.com/permissions and connect again.", "error");
    }

    const data = {
      displayName: account.displayName,
      accessTokenEnc: account.accessToken ? encrypt(account.accessToken) : null,
      refreshTokenEnc,
      expiresAt: account.expiresAt,
      scopes: account.scopes,
    };
    await prisma.platformAccount.upsert({
      where: { platform_externalId: { platform: "YOUTUBE", externalId: account.externalId } },
      create: { platform: "YOUTUBE", externalId: account.externalId, ...data },
      update: data,
    });
    return back(account.displayName, "connected");
  } catch (e) {
    const msg = e instanceof PlatformError ? e.message : "Could not connect the YouTube account.";
    if (!(e instanceof PlatformError)) console.error("[oauth/youtube]", e);
    return back(msg, "error");
  }
}
