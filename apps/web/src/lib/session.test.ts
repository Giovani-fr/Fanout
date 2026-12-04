import { test, before } from "node:test";
import assert from "node:assert/strict";
import {
  createSessionToken,
  inspectSessionToken,
  verifySessionToken,
  sessionCookieOptions,
  sessionTtlMs,
  DEFAULT_SESSION_TTL_DAYS,
  SESSION_TTL_MS,
} from "./session";

const DAY_MS = 24 * 60 * 60 * 1000;

before(() => {
  process.env.SESSION_SECRET = "x".repeat(40);
  delete process.env.SESSION_TTL_DAYS;
});

test("sessionTtlMs defaults to 90 days and validates SESSION_TTL_DAYS", () => {
  assert.equal(DEFAULT_SESSION_TTL_DAYS, 90);
  assert.equal(sessionTtlMs(undefined), 90 * DAY_MS);
  assert.equal(sessionTtlMs(""), 90 * DAY_MS);
  assert.equal(sessionTtlMs("0"), 90 * DAY_MS);
  assert.equal(sessionTtlMs("-5"), 90 * DAY_MS);
  assert.equal(sessionTtlMs("abc"), 90 * DAY_MS);
  assert.equal(sessionTtlMs("30"), 30 * DAY_MS);
  assert.equal(sessionTtlMs("14.9"), 14 * DAY_MS);
  assert.equal(sessionTtlMs("999"), 400 * DAY_MS);
});

test("valid token verifies", async () => {
  assert.equal(await verifySessionToken(await createSessionToken()), true);
});

test("expired token is rejected", async () => {
  const old = await createSessionToken(Date.now() - SESSION_TTL_MS - 1000);
  assert.equal(await verifySessionToken(old), false);
});

test("sliding renewal triggers once past half of TTL", async () => {
  const t0 = 1_700_000_000_000;
  const ttl = 90 * DAY_MS;
  const token = await createSessionToken(t0, ttl);

  const beforeHalf = await inspectSessionToken(token, t0 + 44 * DAY_MS, ttl);
  assert.equal(beforeHalf.valid, true);
  if (beforeHalf.valid) assert.equal(beforeHalf.shouldRenew, false);

  const atHalf = await inspectSessionToken(token, t0 + 45 * DAY_MS, ttl);
  assert.equal(atHalf.valid, true);
  if (atHalf.valid) assert.equal(atHalf.shouldRenew, true);

  const nearEnd = await inspectSessionToken(token, t0 + 89 * DAY_MS, ttl);
  assert.equal(nearEnd.valid, true);
  if (nearEnd.valid) assert.equal(nearEnd.shouldRenew, true);

  const expired = await inspectSessionToken(token, t0 + 90 * DAY_MS + 1, ttl);
  assert.equal(expired.valid, false);
});

test("cookie maxAge follows configured TTL", () => {
  assert.equal(sessionCookieOptions(30 * DAY_MS).maxAge, 30 * 24 * 60 * 60);
});

test("tampered token is rejected", async () => {
  const [exp, sig] = (await createSessionToken()).split(".");
  assert.equal(await verifySessionToken(`${Number(exp) + 1000}.${sig}`), false);
  assert.equal(await verifySessionToken("garbage"), false);
  assert.equal(await verifySessionToken(undefined), false);
});
