import { NextResponse } from "next/server";
import { z } from "zod";
import { enqueuePublish, parseHashtags, prisma } from "@fanout/core";

export const dynamic = "force-dynamic";

const youtubeFields = z.object({
  title: z.string().trim().min(1, "YouTube title is required.").max(100, "YouTube title: 100 characters at most."),
  description: z.string().max(5000, "YouTube description is too long."),
  tags: z.array(z.string().max(100)).max(60),
  hashtags: z.array(z.string().max(100)).max(15, "YouTube ignores hashtags when there are more than 15."),
  privacy: z.enum(["private", "unlisted", "public"]),
});

const schema = z.object({
  uploadId: z.string().min(1, "Upload a video first."),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10000).default(""),
  hashtags: z.array(z.string()).default([]),
  scheduledAt: z.string().datetime().nullable().optional(),
  cleanupPolicy: z.enum(["NOW", "AFTER_DAYS", "NEVER"]),
  cleanupAfterDays: z.number().int().min(1).max(365).default(7),
  // Only platforms with an implemented adapter are accepted for now.
  targets: z.object({
    YOUTUBE: z.object({ accountId: z.string().min(1), fields: youtubeFields }).optional(),
  }),
});

/** Saves the post and one target per selected platform. */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const d = parsed.data;
  if (!d.targets.YOUTUBE) {
    return NextResponse.json({ error: "Select at least one platform." }, { status: 400 });
  }

  const upload = await prisma.upload.findUnique({ where: { id: d.uploadId }, include: { post: true } });
  if (!upload || upload.status !== "COMPLETE") {
    return NextResponse.json({ error: "The video upload is not finished." }, { status: 400 });
  }
  if (upload.post) return NextResponse.json({ error: "This video already belongs to a post." }, { status: 409 });

  const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.YOUTUBE.accountId, platform: "YOUTUBE" } });
  if (!account) return NextResponse.json({ error: "YouTube account not found. Connect it first." }, { status: 400 });

  const post = await prisma.post.create({
    data: {
      title: d.title,
      description: d.description,
      hashtags: parseHashtags(d.hashtags),
      uploadId: upload.id,
      videoPath: upload.tmpPath,
      videoSize: upload.size,
      videoMime: upload.mimeType,
      scheduledAt: d.scheduledAt ? new Date(d.scheduledAt) : null,
      cleanupPolicy: d.cleanupPolicy,
      cleanupAfterDays: d.cleanupAfterDays,
      targets: {
        create: [{ platform: "YOUTUBE", accountId: account.id, fields: d.targets.YOUTUBE.fields }],
      },
    },
  });

  // Queue every target. A scheduled post becomes a delayed job (survives restarts: Redis persists it).
  const targets = await prisma.postTarget.findMany({ where: { postId: post.id } });
  try {
    for (const t of targets) await enqueuePublish(t.id, post.scheduledAt);
  } catch (e) {
    console.error("[posts] could not enqueue:", e instanceof Error ? e.message : e);
    await prisma.postTarget.updateMany({
      where: { postId: post.id },
      data: { status: "ERROR", errorCode: "queue_unavailable", errorMessage: "The publishing queue (Redis) is not reachable. Retry once it is back." },
    });
    return NextResponse.json({ id: post.id, warning: "Saved, but the queue is unavailable." }, { status: 201 });
  }
  return NextResponse.json({ id: post.id }, { status: 201 });
}
