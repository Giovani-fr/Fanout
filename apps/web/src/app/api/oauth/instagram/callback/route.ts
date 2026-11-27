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
      params.get("error") === "access_denied" ? "Access was denied on the Instagram screen." : `Instagram returned: ${params.get("error")}`,
      "error",
    );
  }
  const code = params.get("code");
  if (!code) return back("Instagram did not send an authorization code.", "error");

  try {
    const account = await getAdapter("INSTAGRAM").connect(code);
    const data = {
      displayName: account.displayName,
      // The long-lived access token is the only credential: Instagram has no refresh token.
      accessTokenEnc: account.accessToken ? encrypt(account.accessToken) : null,
      refreshTokenEnc: null,
      expiresAt: account.expiresAt,
      scopes: account.scopes,
      tokenRefreshedAt: new Date(),
      refreshError: null,
      refreshErrorAt: null,
    };
    await prisma.platformAccount.upsert({
      where: { platform_externalId: { platform: "INSTAGRAM", externalId: account.externalId } },
      create: { platform: "INSTAGRAM", externalId: account.externalId, ...data },
      update: data,
    });
    return back(account.displayName, "connected");
  } catch (e) {
    const msg = e instanceof PlatformError ? e.message : "Could not connect the Instagram account.";
    if (!(e instanceof PlatformError)) console.error("[oauth/instagram]", e);
    return back(msg, "error");
  }
}
