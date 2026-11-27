import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionToken } from "./session";

export function checkPassword(password: string): boolean {
  const b64 = process.env.ADMIN_PASSWORD_HASH;
  if (!b64) throw new Error('ADMIN_PASSWORD_HASH is not set (run: npm run hash-password -- "your password")');
  const hash = Buffer.from(b64, "base64").toString("utf8");
  return bcrypt.compareSync(password, hash);
}

/** For route handlers and server components. */
export async function isAuthenticated(): Promise<boolean> {
  return verifySessionToken((await cookies()).get(SESSION_COOKIE)?.value);
}

// Basic brute-force brake: max 5 failures per IP per 15 minutes (in memory, single instance).
const failures = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 15 * 60 * 1000;

export function isLockedOut(ip: string): boolean {
  const f = failures.get(ip);
  if (!f || f.resetAt < Date.now()) return false;
  return f.count >= 5;
}

export function recordFailure(ip: string) {
  const now = Date.now();
  const f = failures.get(ip);
  if (!f || f.resetAt < now) failures.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  else f.count++;
}

export function clearFailures(ip: string) {
  failures.delete(ip);
}
