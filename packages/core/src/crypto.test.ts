import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decrypt, encrypt } from "./crypto";

const key = randomBytes(32).toString("base64");

test("encrypt/decrypt roundtrip", () => {
  const enc = encrypt("refresh-token-123", key);
  assert.notEqual(enc, "refresh-token-123");
  assert.equal(decrypt(enc, key), "refresh-token-123");
});

test("each encryption uses a fresh IV", () => {
  assert.notEqual(encrypt("x", key), encrypt("x", key));
});

test("tampered payload is rejected", () => {
  const parts = encrypt("secret", key).split(":");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decrypt(parts.join(":"), key));
});

test("wrong key is rejected", () => {
  const enc = encrypt("secret", key);
  assert.throws(() => decrypt(enc, randomBytes(32).toString("base64")));
});

test("invalid key length is rejected", () => {
  assert.throws(() => encrypt("x", Buffer.from("short").toString("base64")));
});
