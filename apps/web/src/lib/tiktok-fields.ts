import { LIMITS, truncate } from "@fanout/core/adapt";

export const TIKTOK_PRIVACY_LEVELS = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
] as const;

export type TikTokPrivacyLevel = (typeof TIKTOK_PRIVACY_LEVELS)[number];

const PRIVACY_SET = new Set<string>(TIKTOK_PRIVACY_LEVELS);

export interface TikTokFieldsInput {
  mode?: "direct" | "inbox" | string;
  caption?: string;
  privacyLevel?: string;
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  commercialDisclosure?: boolean;
  brandOrganicToggle?: boolean;
  brandContentToggle?: boolean;
  consentAccepted?: boolean;
  creatorUsername?: string;
}

export type NormalizedTikTokFields =
  | {
      mode: "inbox";
      caption: string;
    }
  | {
      mode: "direct";
      caption: string;
      privacyLevel: TikTokPrivacyLevel;
      disableComment: boolean;
      disableDuet: boolean;
      disableStitch: boolean;
      brandOrganicToggle: boolean;
      brandContentToggle: boolean;
      consentAccepted: true;
      creatorUsername?: string;
    };

export type TikTokFieldsValidation =
  | { ok: true; data: NormalizedTikTokFields }
  | { ok: false; error: string };

/**
 * Pure validation and normalization of TikTok post fields enforcing the mandatory
 * Direct Post UX guidelines (explicit privacy choice, explicit consent, commercial
 * disclosure sub-selection, and disallowing Branded Content as SELF_ONLY).
 */
export function validateTikTokFields(fields: TikTokFieldsInput): TikTokFieldsValidation {
  const rawMode = fields.mode ?? "direct";
  if (rawMode !== "direct" && rawMode !== "inbox") {
    return { ok: false, error: "Invalid TikTok publish mode. Choose Direct Post or Inbox." };
  }

  const caption = truncate(typeof fields.caption === "string" ? fields.caption : "", LIMITS.tiktok.caption);

  if (rawMode === "inbox") {
    return { ok: true, data: { mode: "inbox", caption } };
  }

  const privacyLevel = typeof fields.privacyLevel === "string" ? fields.privacyLevel.trim() : "";
  if (!privacyLevel || !PRIVACY_SET.has(privacyLevel)) {
    return { ok: false, error: "Select a valid TikTok privacy level before publishing." };
  }

  if (fields.consentAccepted !== true) {
    return { ok: false, error: "You must accept TikTok's posting terms before publishing." };
  }

  const commercialDisclosure = Boolean(fields.commercialDisclosure);
  const brandOrganicToggle = commercialDisclosure ? Boolean(fields.brandOrganicToggle) : false;
  const brandContentToggle = commercialDisclosure ? Boolean(fields.brandContentToggle) : false;

  if (commercialDisclosure && !brandOrganicToggle && !brandContentToggle) {
    return {
      ok: false,
      error: "Select Your brand and/or Branded content when commercial content disclosure is turned on.",
    };
  }

  if (brandContentToggle && privacyLevel === "SELF_ONLY") {
    return {
      ok: false,
      error: "Branded content cannot be posted as private (SELF_ONLY) on TikTok. Choose another privacy level.",
    };
  }

  const creatorUsername =
    typeof fields.creatorUsername === "string" && fields.creatorUsername.trim()
      ? fields.creatorUsername.trim().replace(/^@/, "")
      : undefined;

  return {
    ok: true,
    data: {
      mode: "direct",
      caption,
      privacyLevel: privacyLevel as TikTokPrivacyLevel,
      disableComment: fields.disableComment !== undefined ? Boolean(fields.disableComment) : true,
      disableDuet: fields.disableDuet !== undefined ? Boolean(fields.disableDuet) : true,
      disableStitch: fields.disableStitch !== undefined ? Boolean(fields.disableStitch) : true,
      brandOrganicToggle,
      brandContentToggle,
      consentAccepted: true,
      ...(creatorUsername ? { creatorUsername } : {}),
    },
  };
}
