import { test } from "node:test";
import assert from "node:assert/strict";
import { createPostSchema } from "./post-input";

const yt = { accountId: "a1", fields: { title: "T", description: "", tags: [], hashtags: [], privacy: "private" as const } };
const base = { uploadId: "u1", title: "T", cleanupPolicy: "NEVER" as const };

test("accepts YouTube only, Instagram only, or both", () => {
  assert.ok(createPostSchema.safeParse({ ...base, targets: { YOUTUBE: yt } }).success);
  assert.ok(createPostSchema.safeParse({ ...base, targets: { INSTAGRAM: { accountId: "i1", fields: { caption: "hello #a" } } } }).success);
  assert.ok(createPostSchema.safeParse({ ...base, targets: { YOUTUBE: yt, INSTAGRAM: { accountId: "i1", fields: { caption: "" } } } }).success);
});

test("refuses a post with no platform", () => {
  const r = createPostSchema.safeParse({ ...base, targets: {} });
  assert.equal(r.success, false);
  assert.match(r.error?.issues[0]?.message ?? "", /at least one platform/);
});

test("refuses an Instagram caption over 2200 characters, with a readable message", () => {
  const r = createPostSchema.safeParse({ ...base, targets: { INSTAGRAM: { accountId: "i1", fields: { caption: "x".repeat(2201) } } } });
  assert.equal(r.success, false);
  assert.match(r.error?.issues[0]?.message ?? "", /2200/);
});

test("TikTok is not accepted yet: it is dropped, so a TikTok-only post has no platform", () => {
  const r = createPostSchema.safeParse({ ...base, targets: { TIKTOK: { accountId: "t", fields: {} } } });
  assert.equal(r.success, false);
});
