import { NextResponse } from "next/server";
import { describeProblems, enqueuePublish, parseHashtags, prisma, THREADS_MAX_VIDEO_BYTES, validateReelsVideo } from "@fanout/core";
import { createPostSchema } from "@/lib/post-input";
import { validateTikTokFields } from "@/lib/tiktok-fields";

export const dynamic = "force-dynamic";

/** Saves the post and one target per selected platform. */
export async function POST(req: Request) {
  const parsed = createPostSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const d = parsed.data;

  const upload = await prisma.upload.findUnique({ where: { id: d.uploadId }, include: { post: true } });
  if (!upload || upload.status !== "COMPLETE") {
    return NextResponse.json({ error: "The video upload is not finished." }, { status: 400 });
  }
  if (upload.post) return NextResponse.json({ error: "This video already belongs to a post." }, { status: 409 });

  const targets: { platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS" | "FACEBOOK"; accountId: string; fields: object }[] = [];
  const warnings: string[] = [];

  if (d.targets.YOUTUBE) {
    const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.YOUTUBE.accountId, platform: "YOUTUBE" } });
    if (!account) return NextResponse.json({ error: "YouTube account not found. Connect it first." }, { status: 400 });
    targets.push({ platform: "YOUTUBE", accountId: account.id, fields: d.targets.YOUTUBE.fields });
  }

  if (d.targets.INSTAGRAM) {
    const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.INSTAGRAM.accountId, platform: "INSTAGRAM" } });
    if (!account) return NextResponse.json({ error: "Instagram account not found. Connect it first." }, { status: 400 });
    // Catch an unsuitable file now, on this screen, instead of minutes later inside Instagram.
    const check = await validateReelsVideo(upload.tmpPath).catch(() => null);
    if (check?.errors.length) {
      return NextResponse.json({ error: `Instagram Reels: ${describeProblems(check)}` }, { status: 400 });
    }
    warnings.push(...(check?.warnings.map((w) => w.message) ?? []));
    targets.push({ platform: "INSTAGRAM", accountId: account.id, fields: d.targets.INSTAGRAM.fields });
  }

  if (d.targets.TIKTOK) {
    const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.TIKTOK.accountId, platform: "TIKTOK" } });
    if (!account) return NextResponse.json({ error: "TikTok account not found. Connect it first." }, { status: 400 });
    const validated = validateTikTokFields(d.targets.TIKTOK.fields);
    if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });
    targets.push({ platform: "TIKTOK", accountId: account.id, fields: validated.data });
  }

  if (d.targets.THREADS) {
    const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.THREADS.accountId, platform: "THREADS" } });
    if (!account) return NextResponse.json({ error: "Threads account not found. Connect it first." }, { status: 400 });
    if (!/\.(mp4|mov)$/i.test(upload.filename)) {
      return NextResponse.json({ error: "Threads: only MP4 and MOV videos are supported." }, { status: 400 });
    }
    if (upload.size > BigInt(THREADS_MAX_VIDEO_BYTES)) {
      return NextResponse.json({ error: "Threads: videos must be 1 GB or smaller." }, { status: 400 });
    }
    targets.push({ platform: "THREADS", accountId: account.id, fields: d.targets.THREADS.fields });
  }

  if (d.targets.FACEBOOK) {
    const account = await prisma.platformAccount.findFirst({ where: { id: d.targets.FACEBOOK.accountId, platform: "FACEBOOK" } });
    if (!account) return NextResponse.json({ error: "Facebook Page not found. Connect it first." }, { status: 400 });
    targets.push({ platform: "FACEBOOK", accountId: account.id, fields: d.targets.FACEBOOK.fields });
  }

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
      targets: { create: targets },
    },
  });

  // Queue every target. A scheduled post becomes a delayed job (survives restarts: Redis persists it).
  const saved = await prisma.postTarget.findMany({ where: { postId: post.id } });
  try {
    for (const t of saved) await enqueuePublish(t.id, post.scheduledAt);
  } catch (e) {
    console.error("[posts] could not enqueue:", e instanceof Error ? e.message : e);
    await prisma.postTarget.updateMany({
      where: { postId: post.id },
      data: { status: "ERROR", errorCode: "queue_unavailable", errorMessage: "The publishing queue (Redis) is not reachable. Retry once it is back." },
    });
    return NextResponse.json({ id: post.id, warning: "Saved, but the queue is unavailable.", warnings }, { status: 201 });
  }
  return NextResponse.json({ id: post.id, warnings }, { status: 201 });
}
