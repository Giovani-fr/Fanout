import { NextResponse, type NextRequest } from "next/server";
import { createSessionToken, inspectSessionToken, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

const PUBLIC_PATHS = ["/login", "/terms", "/privacy", "/api/health", "/api/auth/login"];

export function isPublicPath(pathname: string): boolean {
  return pathname === "/" || PUBLIC_PATHS.includes(pathname);
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.includes(pathname)) return NextResponse.next();

  const session = await inspectSessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (session.valid) {
    const res = NextResponse.next();
    if (session.shouldRenew && pathname !== "/api/auth/logout") {
      res.cookies.set(SESSION_COOKIE, await createSessionToken(), sessionCookieOptions());
    }
    return res;
  }

  if (pathname === "/") return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
