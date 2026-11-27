import { prisma } from "@fanout/core";

export type TargetView = {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK";
  status: "PENDING" | "UPLOADING" | "PUBLISHED" | "ERROR";
  progress: number;
  url: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
};

export type PostView = {
  id: string;
  title: string;
  createdAt: string;
  scheduledAt: string | null;
  videoDeleted: boolean;
  targets: TargetView[];
};

export async function loadPostView(id: string): Promise<PostView | null> {
  const post = await prisma.post.findUnique({ where: { id }, include: { targets: { orderBy: { platform: "asc" } } } });
  return post && toView(post);
}

export async function loadRecentPosts(limit = 20): Promise<PostView[]> {
  const posts = await prisma.post.findMany({ orderBy: { createdAt: "desc" }, take: limit, include: { targets: { orderBy: { platform: "asc" } } } });
  return posts.map(toView);
}

function toView(post: Awaited<ReturnType<typeof prisma.post.findMany<{ include: { targets: true } }>>>[number]): PostView {
  return {
    id: post.id,
    title: post.title,
    createdAt: post.createdAt.toISOString(),
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    videoDeleted: Boolean(post.videoDeletedAt),
    targets: post.targets.map((t) => ({
      id: t.id,
      platform: t.platform,
      status: t.status,
      progress: t.progress,
      url: t.url,
      errorMessage: t.errorMessage,
      publishedAt: t.publishedAt?.toISOString() ?? null,
    })),
  };
}

export const isActive = (p: PostView) => p.targets.some((t) => t.status === "PENDING" || t.status === "UPLOADING");
