import { test } from "node:test";
import assert from "node:assert/strict";
import { createMediaGrant, mediaLimits, memoryGrantStore, MEDIA_TOKEN_RE, newMediaToken } from "./media-token";

const grant = { path: "/data/uploads/videos/v.mp4", mime: "video/mp4", size: 1234 };

test("tokens are 32 random bytes, URL-safe and different every time", () => {
  const a = newMediaToken();
  assert.match(a, MEDIA_TOKEN_RE);
  assert.notEqual(a, newMediaToken());
});

test("limits: 60 minutes and 30 requests by default, configurable", () => {
  assert.deepEqual(mediaLimits({}), { ttlSeconds: 3600, maxRequests: 30 });
  assert.deepEqual(mediaLimits({ MEDIA_TOKEN_TTL_MINUTES: "15", MEDIA_TOKEN_MAX_REQUESTS: "50" }), { ttlSeconds: 900, maxRequests: 50 });
  assert.deepEqual(mediaLimits({ MEDIA_TOKEN_TTL_MINUTES: "abc", MEDIA_TOKEN_MAX_REQUESTS: "0" }), { ttlSeconds: 3600, maxRequests: 30 });
});

test("a grant works until the request cap, counting every request (HEAD, Range, retries)", async () => {
  const store = memoryGrantStore();
  const { token } = await createMediaGrant(store, grant, { ttlSeconds: 3600, maxRequests: 3 });
  for (let i = 0; i < 3; i++) assert.deepEqual(await store.consume(token), grant);
  assert.equal(await store.consume(token), null);
});

test("a grant expires", async () => {
  let t = 1_000_000;
  const store = memoryGrantStore(() => t);
  const { token, expiresAt } = await createMediaGrant(store, grant, { ttlSeconds: 60, maxRequests: 10 }, t);
  assert.equal(expiresAt.getTime(), t + 60_000);
  t += 59_000;
  assert.ok(await store.consume(token));
  t += 2_000;
  assert.equal(await store.consume(token), null);
});

test("revoking removes the grant at once; unknown tokens are refused", async () => {
  const store = memoryGrantStore();
  const { token } = await createMediaGrant(store, grant);
  await store.revoke(token);
  assert.equal(await store.consume(token), null);
  assert.equal(await store.consume(newMediaToken()), null);
});
