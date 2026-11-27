import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createSessionToken, verifySessionToken, SESSION_TTL_MS } from "./session";

before(() => {
  process.env.SESSION_SECRET = "x".repeat(40);
});

test("valid token verifies", async () => {
  assert.equal(await verifySessionToken(await createSessionToken()), true);
});

test("expired token is rejected", async () => {
  const old = await createSessionToken(Date.now() - SESSION_TTL_MS - 1000);
  assert.equal(await verifySessionToken(old), false);
});

test("tampered token is rejected", async () => {
  const [exp, sig] = (await createSessionToken()).split(".");
  assert.equal(await verifySessionToken(`${Number(exp) + 1000}.${sig}`), false);
  assert.equal(await verifySessionToken("garbage"), false);
  assert.equal(await verifySessionToken(undefined), false);
});
