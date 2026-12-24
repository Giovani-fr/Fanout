import { notFound } from "next/navigation";
import { loadPostView } from "@/lib/post-view";
import { AppHeader } from "../../app-header";
import { PostStatus } from "./post-status";
import { PostTexts } from "./post-texts";

export const dynamic = "force-dynamic";

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const view = await loadPostView((await params).id);
  if (!view) notFound();
  return (
    <>
      <AppHeader />
      <main className="page-container stack-lg">
        <PostStatus initial={view} />
        <PostTexts post={view} />
      </main>
    </>
  );
}
