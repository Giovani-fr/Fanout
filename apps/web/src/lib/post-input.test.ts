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

test("accepts Threads target and rejects text over 500 chars or 500 UTF-8 bytes", () => {
  const ok = createPostSchema.safeParse({
    ...base,
    targets: { THREADS: { accountId: "th1", fields: { caption: "Hello Threads #video" } } },
  });
  assert.equal(ok.success, true);

  const tooManyChars = createPostSchema.safeParse({
    ...base,
    targets: { THREADS: { accountId: "th1", fields: { caption: "a".repeat(501) } } },
  });
  assert.equal(tooManyChars.success, false);

  // 130 emojis = 260 UTF-16 code units (< 500) but 520 UTF-8 bytes (> 500)
  const tooManyBytes = createPostSchema.safeParse({
    ...base,
    targets: { THREADS: { accountId: "th1", fields: { caption: "🔥".repeat(130) } } },
  });
  assert.equal(tooManyBytes.success, false);
  assert.match(tooManyBytes.error?.issues[0]?.message ?? "", /500 UTF-8 bytes/);
});

test("accepts Facebook Reel and Page Video targets and rejects caption over 2200 chars", () => {
  const reelOk = createPostSchema.safeParse({
    ...base,
    targets: { FACEBOOK: { accountId: "fb1", fields: { caption: "Reel caption #fb" } } },
  });
  assert.equal(reelOk.success, true);
  if (reelOk.success) assert.equal(reelOk.data.targets.FACEBOOK?.fields.format, "reel");

  const videoOk = createPostSchema.safeParse({
    ...base,
    targets: { FACEBOOK: { accountId: "fb1", fields: { format: "video", title: "Talk", caption: "Long video" } } },
  });
  assert.equal(videoOk.success, true);

  const tooLong = createPostSchema.safeParse({
    ...base,
    targets: { FACEBOOK: { accountId: "fb1", fields: { format: "reel", caption: "x".repeat(2201) } } },
  });
  assert.equal(tooLong.success, false);
  assert.match(tooLong.error?.issues[0]?.message ?? "", /2200/);
});
