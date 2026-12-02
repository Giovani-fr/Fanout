import { NextResponse } from "next/server";
import { deletePost } from "@/lib/delete-post";
import { loadPostView } from "@/lib/post-view";

export const dynamic = "force-dynamic";

/** Polled by the status page while something is still running. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const view = await loadPostView((await params).id);
  if (!view) return NextResponse.json({ error: "Post not found." }, { status: 404 });
  return NextResponse.json(view);
}

/** Removes the post from Fanout's history and deletes its local video if present. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const res = await deletePost((await params).id);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json({ deleted: true });
}
