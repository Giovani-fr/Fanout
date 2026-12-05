import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { encrypt, facebookAdapter, PlatformError, prisma } from "@fanout/core";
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
        ? "Access was denied on the Facebook screen."
        : `Facebook returned: ${desc ? `${err} (${desc})` : err}`,
      "error",
    );
  }
  const code = params.get("code");
  if (!code) return back("Facebook did not send an authorization code.", "error");

  try {
    // One login can share several Facebook Pages; each Page has its own Page Access Token.
    const pages = await facebookAdapter.connectAll(code);
    for (const page of pages) {
      const data = {
        displayName: page.displayName,
        accessTokenEnc: page.accessToken ? encrypt(page.accessToken) : null,
        refreshTokenEnc: null,
        expiresAt: page.expiresAt,
        scopes: page.scopes,
        authError: null,
        authErrorAt: null,
      };
      await prisma.platformAccount.upsert({
        where: { platform_externalId: { platform: "FACEBOOK", externalId: page.externalId } },
        create: { platform: "FACEBOOK", externalId: page.externalId, ...data },
        update: data,
      });
    }
    return back(pages.map((p) => p.displayName).join(", "), "connected");
  } catch (e) {
    const msg = e instanceof PlatformError ? e.message : "Could not connect the Facebook Page.";
    if (!(e instanceof PlatformError)) console.error("[oauth/facebook]", e);
    return back(msg, "error");
  }
}
