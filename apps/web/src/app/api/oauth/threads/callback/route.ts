import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { encrypt, PlatformError, prisma, threadsAdapter } from "@fanout/core";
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
  const err = params.get("error");
  if (err) {
    const desc = params.get("error_description") ?? params.get("error_reason");
    return back(
      err === "access_denied"
        ? "Access was denied on the Threads screen."
        : `Threads returned: ${desc ? `${err} (${desc})` : err}`,
      "error",
    );
  }
  const code = params.get("code");
  if (!code) return back("Threads did not send an authorization code.", "error");

  try {
    const account = await threadsAdapter.connect(code);
    const data = {
      displayName: account.displayName,
      accessTokenEnc: account.accessToken ? encrypt(account.accessToken) : null,
      refreshTokenEnc: account.refreshToken ? encrypt(account.refreshToken) : null,
      expiresAt: account.expiresAt,
      scopes: account.scopes,
      authError: null,
      authErrorAt: null,
    };
    await prisma.platformAccount.upsert({
      where: { platform_externalId: { platform: "THREADS", externalId: account.externalId } },
      create: { platform: "THREADS", externalId: account.externalId, ...data },
      update: data,
    });
    return back(`@${account.displayName}`, "connected");
  } catch (e) {
    const msg = e instanceof PlatformError ? e.message : "Could not connect the Threads account.";
    if (!(e instanceof PlatformError)) console.error("[oauth/threads]", e);
    return back(msg, "error");
  }
}
