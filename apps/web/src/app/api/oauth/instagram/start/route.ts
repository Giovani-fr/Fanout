import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getAdapter } from "@fanout/core";
import { appUrl } from "@/lib/app-url";

export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "fanout_oauth_state";

export async function GET() {
  const state = randomBytes(24).toString("hex");
  let authUrl: string;
  try {
    authUrl = getAdapter("INSTAGRAM").getAuthUrl(state);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not start the Instagram login.";
    return NextResponse.redirect(appUrl(`/accounts?error=${encodeURIComponent(msg)}`));
  }
  const res = NextResponse.redirect(authUrl);
  // CSRF protection: the callback must return the same state we stored here.
  res.cookies.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.SESSION_COOKIE_SECURE === "true",
    path: "/api/oauth",
    maxAge: 600,
  });
  return res;
}
