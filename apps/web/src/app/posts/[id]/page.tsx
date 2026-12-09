import { notFound } from "next/navigation";
import { loadPostView } from "@/lib/post-view";
import { PostStatus } from "./post-status";
import { PostTexts } from "./post-texts";

export const dynamic = "force-dynamic";

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const view = await loadPostView((await params).id);
  if (!view) notFound();
  return (
    <main style={{ padding: 32, maxWidth: 760 }}>
      <p>
        <a href="/">← Home</a>
      </p>
      <h1>{view.title}</h1>
      <p>
        <small>Created {new Date(view.createdAt).toLocaleString()}</small>
      </p>
      <PostStatus initial={view} />
      <PostTexts post={view} />
    </main>
  );
}
