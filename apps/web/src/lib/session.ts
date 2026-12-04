// Session = signed cookie "<expiresAtMs>.<hmac>". Uses Web Crypto so it also works in middleware.
export const SESSION_COOKIE = "fanout_session";
export const DEFAULT_SESSION_TTL_DAYS = 90;
const MAX_SESSION_TTL_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = DEFAULT_SESSION_TTL_DAYS * DAY_MS;

const enc = new TextEncoder();

export function sessionTtlMs(raw = process.env.SESSION_TTL_DAYS): number {
  if (!raw || !raw.trim()) return SESSION_TTL_MS;
  const days = Number(raw.trim());
  if (!Number.isFinite(days) || days < 1) return SESSION_TTL_MS;
  return Math.min(Math.floor(days), MAX_SESSION_TTL_DAYS) * DAY_MS;
}

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (>= 32 chars)");
  return s;
}

async function hmacKey(usage: KeyUsage) {
  return crypto.subtle.importKey("raw", enc.encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => new Uint8Array(hex.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);

export type SessionInspection =
  | { valid: false }
  | { valid: true; expiresAt: number; shouldRenew: boolean };

export async function createSessionToken(now = Date.now(), ttlMs = sessionTtlMs()): Promise<string> {
  const exp = String(now + ttlMs);
  const sig = await crypto.subtle.sign("HMAC", await hmacKey("sign"), enc.encode(exp));
  return `${exp}.${toHex(sig)}`;
}

export async function inspectSessionToken(
  token: string | undefined,
  now = Date.now(),
  ttlMs = sessionTtlMs(),
): Promise<SessionInspection> {
  if (!token) return { valid: false };
  const [exp, sig] = token.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return { valid: false };
  const expiresAt = Number(exp);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < now) return { valid: false };
  const ok = await crypto.subtle.verify("HMAC", await hmacKey("verify"), fromHex(sig), enc.encode(exp));
  if (!ok) return { valid: false };
  return { valid: true, expiresAt, shouldRenew: expiresAt - now <= ttlMs / 2 };
}

export async function verifySessionToken(token: string | undefined, now = Date.now()): Promise<boolean> {
  return (await inspectSessionToken(token, now)).valid;
}

export function sessionCookieOptions(ttlMs = sessionTtlMs()) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.SESSION_COOKIE_SECURE === "true",
    path: "/",
    maxAge: Math.floor(ttlMs / 1000),
  };
}
