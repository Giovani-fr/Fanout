import { NextResponse } from "next/server";
import { loadPostView } from "@/lib/post-view";

export const dynamic = "force-dynamic";

/** Polled by the status page while something is still running. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const view = await loadPostView((await params).id);
  if (!view) return NextResponse.json({ error: "Post not found." }, { status: 404 });
  return NextResponse.json(view);
}
