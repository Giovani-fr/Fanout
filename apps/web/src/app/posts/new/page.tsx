import { isAiEnabled, prisma, tiktokPublishMode } from "@fanout/core";
import { defaultCleanup, defaultPrivacy } from "@/lib/config";
import { NewPostForm } from "./new-post-form";

export const dynamic = "force-dynamic";

export default async function NewPostPage() {
  const all = await prisma.platformAccount.findMany({
    where: { platform: { in: ["YOUTUBE", "INSTAGRAM", "TIKTOK", "THREADS", "FACEBOOK"] } },
    select: { id: true, platform: true, displayName: true, authError: true },
    orderBy: { createdAt: "asc" },
  });
  const accounts = {
    YOUTUBE: all.filter((a) => a.platform === "YOUTUBE").map((a) => ({ id: a.id, displayName: a.displayName })),
    // A rejected login is still listed, with a note, so the reason is visible instead of the account vanishing.
    INSTAGRAM: all
      .filter((a) => a.platform === "INSTAGRAM")
      .map((a) => ({ id: a.id, displayName: `@${a.displayName}`, problem: a.authError ?? undefined })),
    TIKTOK: all
      .filter((a) => a.platform === "TIKTOK")
      .map((a) => ({ id: a.id, displayName: a.displayName, problem: a.authError ?? undefined })),
    THREADS: all
      .filter((a) => a.platform === "THREADS")
      .map((a) => ({ id: a.id, displayName: `@${a.displayName}`, problem: a.authError ?? undefined })),
    FACEBOOK: all
      .filter((a) => a.platform === "FACEBOOK")
      .map((a) => ({ id: a.id, displayName: a.displayName, problem: a.authError ?? undefined })),
  };
  return (
    <main style={{ padding: 32, maxWidth: 760 }}>
      <p>
        <a href="/">← Home</a>
      </p>
      <h1>New post</h1>
      <NewPostForm
        aiAvailable={isAiEnabled()}
        accounts={accounts}
        defaultPrivacy={defaultPrivacy()}
        defaultCleanup={defaultCleanup()}
        defaultTikTokMode={tiktokPublishMode()}
      />
    </main>
  );
}
