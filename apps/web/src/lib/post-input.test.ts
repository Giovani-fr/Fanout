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

test("accepts TikTok direct and inbox targets and rejects invalid TikTok direct fields", () => {
  const directOk = createPostSchema.safeParse({
    ...base,
    targets: {
      TIKTOK: {
        accountId: "t1",
        fields: { mode: "direct", caption: "hi", privacyLevel: "SELF_ONLY", consentAccepted: true },
      },
    },
  });
  assert.equal(directOk.success, true);

  const inboxOk = createPostSchema.safeParse({
    ...base,
    targets: {
      TIKTOK: {
        accountId: "t1",
        fields: { mode: "inbox", caption: "draft caption" },
      },
    },
  });
  assert.equal(inboxOk.success, true);

  const missingPrivacy = createPostSchema.safeParse({
    ...base,
    targets: { TIKTOK: { accountId: "t1", fields: { mode: "direct", caption: "hi", consentAccepted: true } } },
  });
  assert.equal(missingPrivacy.success, false);
});
