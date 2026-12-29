import { z } from "zod";
import { LIMITS, utf8ByteLength } from "@fanout/core/adapt";
import { validateTikTokFields } from "./tiktok-fields";

export const youtubeFields = z.object({
  title: z.string().trim().min(1, "YouTube title is required.").max(100, "YouTube title: 100 characters at most."),
  description: z.string().max(5000, "YouTube description is too long."),
  tags: z.array(z.string().max(100)).max(60),
  hashtags: z.array(z.string().max(100)).max(15, "YouTube ignores hashtags when there are more than 15."),
  privacy: z.enum(["private", "unlisted", "public"]),
});

/** The Instagram caption already carries the hashtags: Instagram has no separate hashtag field. */
export const instagramFields = z.object({
  caption: z.string().max(LIMITS.instagram.caption, `Instagram caption: ${LIMITS.instagram.caption} characters at most.`),
});

export const tiktokFields = z
  .object({
    mode: z.enum(["direct", "inbox"]).default("direct"),
    caption: z.string().max(LIMITS.tiktok.caption, `TikTok caption: ${LIMITS.tiktok.caption} characters at most.`).default(""),
    privacyLevel: z.string().optional(),
    disableComment: z.boolean().optional(),
    disableDuet: z.boolean().optional(),
    disableStitch: z.boolean().optional(),
    commercialDisclosure: z.boolean().optional(),
    brandOrganicToggle: z.boolean().optional(),
    brandContentToggle: z.boolean().optional(),
    consentAccepted: z.boolean().optional(),
    creatorUsername: z.string().max(100).optional(),
  })
  .superRefine((val, ctx) => {
    const res = validateTikTokFields(val);
    if (!res.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: res.error });
    }
  });

/** Threads post text (includes hashtags): max 500 characters and 500 UTF-8 bytes. */
export const threadsFields = z.object({
  caption: z
    .string()
    .refine((s) => Array.from(s).length <= LIMITS.threads.caption, {
      message: `Threads text: ${LIMITS.threads.caption} characters at most.`,
    })
    .refine((s) => utf8ByteLength(s) <= LIMITS.threads.caption, {
      message: `Threads text: ${LIMITS.threads.caption} UTF-8 bytes at most (accents and emojis count in UTF-8).`,
    }),
});

export const facebookFields = z.object({
  format: z.enum(["reel", "video"]).default("reel"),
  caption: z.string().max(LIMITS.facebook.caption, `Facebook caption: ${LIMITS.facebook.caption} characters at most.`),
  title: z.string().max(255, "Facebook title: 255 characters at most.").optional(),
});

export const createPostSchema = z
  .object({
    uploadId: z.string().min(1, "Upload a video first."),
    title: z.string().trim().min(1).max(300),
    description: z.string().max(10000).default(""),
    hashtags: z.array(z.string()).default([]),
    scheduledAt: z.string().datetime().nullable().optional(),
    cleanupPolicy: z.enum(["NOW", "AFTER_DAYS", "NEVER"]),
    cleanupAfterDays: z.number().int().min(1).max(365).default(7),
    targets: z.object({
      YOUTUBE: z.object({ accountId: z.string().min(1), fields: youtubeFields }).optional(),
      INSTAGRAM: z.object({ accountId: z.string().min(1), fields: instagramFields }).optional(),
      TIKTOK: z.object({ accountId: z.string().min(1), fields: tiktokFields }).optional(),
      THREADS: z.object({ accountId: z.string().min(1), fields: threadsFields }).optional(),
      FACEBOOK: z.object({ accountId: z.string().min(1), fields: facebookFields }).optional(),
    }),
  })
  .refine((d) => d.targets.YOUTUBE || d.targets.INSTAGRAM || d.targets.TIKTOK || d.targets.THREADS || d.targets.FACEBOOK, {
    message: "Select at least one platform.",
    path: ["targets"],
  });

export type CreatePostInput = z.infer<typeof createPostSchema>;
