import { NextResponse } from "next/server";
import { enqueuePublish, prisma } from "@fanout/core";

export const dynamic = "force-dynamic";

/** Retry a failed publication. Only targets in ERROR can be retried. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const target = await prisma.postTarget.findUnique({ where: { id }, include: { post: true } });
  if (!target) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (target.status !== "ERROR") return NextResponse.json({ error: "Only failed publications can be retried." }, { status: 409 });
  if (target.post.videoDeletedAt) {
    return NextResponse.json({ error: "The video file was already deleted. Create a new post with the video." }, { status: 410 });
  }

  // Compare-and-set so a double click cannot queue two uploads.
  const res = await prisma.postTarget.updateMany({
    where: { id, status: "ERROR" },
    data: { status: "PENDING", progress: 0, errorCode: null, errorMessage: null },
  });
  if (res.count !== 1) return NextResponse.json({ error: "Already retrying." }, { status: 409 });

  try {
    await enqueuePublish(id);
  } catch {
    await prisma.postTarget.update({
      where: { id },
      data: { status: "ERROR", errorCode: "queue_unavailable", errorMessage: "The publishing queue (Redis) is not reachable. Try again shortly." },
    });
    return NextResponse.json({ error: "The publishing queue is not reachable." }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
