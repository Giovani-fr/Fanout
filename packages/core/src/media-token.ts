import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";

/**
 * Temporary public links for videos (Instagram downloads the file from a public URL).
 * A link is an unguessable token with an expiry and a cap on the number of requests.
 * This module only needs Redis: the media service never talks to the database.
 */
export interface MediaGrant {
  /** Absolute path of the video inside the upload directory. */
  path: string;
  mime: string;
  size: number;
}

export interface MediaGrantStore {
  create(token: string, grant: MediaGrant, ttlSeconds: number, maxRequests: number): Promise<void>;
  /** Counts the request and returns the grant, or null when it is missing, expired or used up. */
  consume(token: string): Promise<MediaGrant | null>;
  revoke(token: string): Promise<void>;
}

/** 32 random bytes in base64url. */
export const MEDIA_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function newMediaToken(): string {
  return randomBytes(32).toString("base64url");
}

export const DEFAULT_MEDIA_TTL_MINUTES = 60;
/** Meta may send HEAD, Range requests and retries for one download, so leave plenty of room. */
export const DEFAULT_MEDIA_MAX_REQUESTS = 30;

export function mediaLimits(env: NodeJS.ProcessEnv = process.env) {
  const minutes = Number(env.MEDIA_TOKEN_TTL_MINUTES);
  const max = Number(env.MEDIA_TOKEN_MAX_REQUESTS);
  return {
    ttlSeconds: Math.round((Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_MEDIA_TTL_MINUTES) * 60),
    maxRequests: Number.isFinite(max) && max >= 1 ? Math.floor(max) : DEFAULT_MEDIA_MAX_REQUESTS,
  };
}

export async function createMediaGrant(
  store: MediaGrantStore,
  grant: MediaGrant,
  limits = mediaLimits(),
  now = Date.now(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = newMediaToken();
  await store.create(token, grant, limits.ttlSeconds, limits.maxRequests);
  return { token, expiresAt: new Date(now + limits.ttlSeconds * 1000) };
}

const PREFIX = "fanout:media:";

// Counting and reading happen in one atomic step, so parallel requests cannot overshoot the cap.
const CONSUME_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then return false end
local n = redis.call('HINCRBY', KEYS[1], 'hits', 1)
if n > tonumber(redis.call('HGET', KEYS[1], 'max')) then return false end
return redis.call('HMGET', KEYS[1], 'path', 'mime', 'size')
`;

export function createMediaRedis(url = process.env.REDIS_URL ?? "redis://localhost:6379"): Redis {
  return new Redis(url, { maxRetriesPerRequest: 2 });
}

export function redisGrantStore(redis: Redis): MediaGrantStore {
  return {
    async create(token, grant, ttlSeconds, maxRequests) {
      const key = PREFIX + token;
      await redis
        .multi()
        .hset(key, { path: grant.path, mime: grant.mime, size: String(grant.size), max: String(maxRequests), hits: "0" })
        .expire(key, ttlSeconds)
        .exec();
    },
    async consume(token) {
      const res = (await redis.eval(CONSUME_LUA, 1, PREFIX + token)) as [string, string, string] | null;
      if (!res) return null;
      return { path: res[0], mime: res[1], size: Number(res[2]) };
    },
    async revoke(token) {
      await redis.del(PREFIX + token);
    },
  };
}

/** Same rules without Redis: used by tests. */
export function memoryGrantStore(now: () => number = Date.now): MediaGrantStore {
  const map = new Map<string, { grant: MediaGrant; expires: number; max: number; hits: number }>();
  return {
    async create(token, grant, ttlSeconds, maxRequests) {
      map.set(token, { grant, expires: now() + ttlSeconds * 1000, max: maxRequests, hits: 0 });
    },
    async consume(token) {
      const e = map.get(token);
      if (!e) return null;
      if (now() >= e.expires) {
        map.delete(token);
        return null;
      }
      return ++e.hits > e.max ? null : e.grant;
    },
    async revoke(token) {
      map.delete(token);
    },
  };
}
