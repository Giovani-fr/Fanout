import { z } from "zod";
import { LIMITS } from "@fanout/core/adapt";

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

export const createPostSchema = z
  .object({
    uploadId: z.string().min(1, "Upload a video first."),
    title: z.string().trim().min(1).max(300),
    description: z.string().max(10000).default(""),
    hashtags: z.array(z.string()).default([]),
    scheduledAt: z.string().datetime().nullable().optional(),
    cleanupPolicy: z.enum(["NOW", "AFTER_DAYS", "NEVER"]),
    cleanupAfterDays: z.number().int().min(1).max(365).default(7),
    // Only platforms with an implemented adapter are accepted.
    targets: z.object({
      YOUTUBE: z.object({ accountId: z.string().min(1), fields: youtubeFields }).optional(),
      INSTAGRAM: z.object({ accountId: z.string().min(1), fields: instagramFields }).optional(),
    }),
  })
  .refine((d) => d.targets.YOUTUBE || d.targets.INSTAGRAM, { message: "Select at least one platform.", path: ["targets"] });

export type CreatePostInput = z.infer<typeof createPostSchema>;
