import { test } from "node:test";
import assert from "node:assert/strict";
import { lastPacificMidnight, nextPacificMidnight } from "./quota";
import { youtubeError } from "./adapters/youtube";

test("next reset in summer (PDT = UTC-7)", () => {
  assert.equal(nextPacificMidnight(new Date("2026-07-10T15:00:00Z")).toISOString(), "2026-07-11T07:00:00.000Z");
});

test("next reset in winter (PST = UTC-8)", () => {
  assert.equal(nextPacificMidnight(new Date("2026-11-27T10:00:00Z")).toISOString(), "2026-11-28T08:00:00.000Z");
});

test("just before and after the reset", () => {
  // 07:59 UTC on Nov 27 = 23:59 PST Nov 26 -> next midnight is 08:00 UTC the same day
  assert.equal(nextPacificMidnight(new Date("2026-11-27T07:59:00Z")).toISOString(), "2026-11-27T08:00:00.000Z");
  assert.equal(nextPacificMidnight(new Date("2026-11-27T08:00:00Z")).toISOString(), "2026-11-28T08:00:00.000Z");
});

test("last reset marks the start of the quota day", () => {
  assert.equal(lastPacificMidnight(new Date("2026-11-27T10:00:00Z")).toISOString(), "2026-11-27T08:00:00.000Z");
  assert.equal(lastPacificMidnight(new Date("2026-11-27T07:00:00Z")).toISOString(), "2026-11-26T08:00:00.000Z");
});

test("quota errors are retryable after the reset", () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const e = youtubeError(403, { error: { errors: [{ reason: "quotaExceeded" }] } }, now);
  assert.equal(e.code, "quota_exceeded");
  assert.equal(e.retryable, true);
  assert.equal(e.retryAt?.toISOString(), "2026-11-28T08:00:00.000Z");
});

test("other YouTube errors map to readable, non-retryable messages", () => {
  assert.equal(youtubeError(400, { error: { errors: [{ reason: "uploadLimitExceeded" }] } }).retryable, false);
  assert.equal(youtubeError(403, { error: { errors: [{ reason: "forbiddenPrivacySetting" }] } }).code, "privacy_forbidden");
  assert.equal(youtubeError(400, { error: { errors: [{ reason: "invalidTitle" }] } }).code, "invalid_metadata");
  assert.equal(youtubeError(401, null).code, "reauth_required");
  assert.equal(youtubeError(503, null).retryable, true);
});
