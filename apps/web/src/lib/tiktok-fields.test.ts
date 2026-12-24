import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS } from "@fanout/core/adapt";
import { validateTikTokFields } from "./tiktok-fields";

test("direct mode requires valid privacyLevel and explicit consent, and defaults interactions to disabled", () => {
  const missingPrivacy = validateTikTokFields({ mode: "direct", caption: "hi", consentAccepted: true });
  assert.equal(missingPrivacy.ok, false);

  const emptyPrivacy = validateTikTokFields({ mode: "direct", privacyLevel: "", consentAccepted: true });
  assert.equal(emptyPrivacy.ok, false);

  const badPrivacy = validateTikTokFields({ mode: "direct", privacyLevel: "EVERYONE", consentAccepted: true });
  assert.equal(badPrivacy.ok, false);

  const missingConsent = validateTikTokFields({ mode: "direct", privacyLevel: "SELF_ONLY", consentAccepted: false });
  assert.equal(missingConsent.ok, false);

  const omittedConsent = validateTikTokFields({ mode: "direct", privacyLevel: "SELF_ONLY" });
  assert.equal(omittedConsent.ok, false);

  const ok = validateTikTokFields({
    mode: "direct",
    caption: "Hello TikTok #demo",
    privacyLevel: "SELF_ONLY",
    consentAccepted: true,
  });
  assert.equal(ok.ok, true);
  if (ok.ok && ok.data.mode === "direct") {
    assert.equal(ok.data.privacyLevel, "SELF_ONLY");
    assert.equal(ok.data.disableComment, true);
    assert.equal(ok.data.disableDuet, true);
    assert.equal(ok.data.disableStitch, true);
    assert.equal(ok.data.brandOrganicToggle, false);
    assert.equal(ok.data.brandContentToggle, false);
    assert.equal(ok.data.consentAccepted, true);
  }
});

test("direct mode enforces commercial disclosure sub-selection and blocks Branded Content with SELF_ONLY", () => {
  const emptyCommercial = validateTikTokFields({
    mode: "direct",
    privacyLevel: "PUBLIC_TO_EVERYONE",
    consentAccepted: true,
    commercialDisclosure: true,
  });
  assert.equal(emptyCommercial.ok, false);

  const brandedPrivate = validateTikTokFields({
    mode: "direct",
    privacyLevel: "SELF_ONLY",
    consentAccepted: true,
    commercialDisclosure: true,
    brandContentToggle: true,
  });
  assert.equal(brandedPrivate.ok, false);
  if (!brandedPrivate.ok) assert.match(brandedPrivate.error, /SELF_ONLY/);

  const brandedPublic = validateTikTokFields({
    mode: "direct",
    privacyLevel: "PUBLIC_TO_EVERYONE",
    consentAccepted: true,
    commercialDisclosure: true,
    brandContentToggle: true,
    disableComment: false,
    creatorUsername: "@demo_creator",
  });
  assert.equal(brandedPublic.ok, true);
  if (brandedPublic.ok && brandedPublic.data.mode === "direct") {
    assert.equal(brandedPublic.data.brandContentToggle, true);
    assert.equal(brandedPublic.data.brandOrganicToggle, false);
    assert.equal(brandedPublic.data.disableComment, false);
    assert.equal(brandedPublic.data.creatorUsername, "demo_creator");
  }
});

test("inbox mode skips privacy/consent requirements and truncates long captions", () => {
  const longCaption = "a".repeat(LIMITS.tiktok.caption + 50);
  const res = validateTikTokFields({ mode: "inbox", caption: longCaption });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.data.mode, "inbox");
    assert.ok(res.data.caption.length <= LIMITS.tiktok.caption);
  }
});
