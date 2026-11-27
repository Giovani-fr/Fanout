import { isAiEnabled, prisma } from "@fanout/core";
import { defaultCleanup, defaultPrivacy } from "@/lib/config";
import { NewPostForm } from "./new-post-form";

export const dynamic = "force-dynamic";

export default async function NewPostPage() {
  const accounts = await prisma.platformAccount.findMany({
    where: { platform: "YOUTUBE" },
    select: { id: true, displayName: true },
    orderBy: { createdAt: "asc" },
  });
  return (
    <main style={{ padding: 32, maxWidth: 760 }}>
      <p>
        <a href="/">← Home</a>
      </p>
      <h1>New post</h1>
      <NewPostForm aiAvailable={isAiEnabled()} accounts={accounts} defaultPrivacy={defaultPrivacy()} defaultCleanup={defaultCleanup()} />
    </main>
  );
}
