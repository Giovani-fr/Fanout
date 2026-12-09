import { prisma } from "@fanout/core";
import {
  buildSuggestions,
  formatTargetPreview,
  type Platform,
  type SuggestedTextView,
} from "./post-text-format";

export type { Platform, SuggestedTextView };

export type TargetView = {
  id: string;
  platform: Platform;
  status: "PENDING" | "UPLOADING" | "PUBLISHED" | "ERROR";
  progress: number;
  url: string | null;
  errorMessage: string | null;
  publishedAt: string | null;
  mode?: "direct" | "inbox";
  caption?: string;
  textPreview: string;
};

export type PostView = {
  id: string;
  title: string;
  description: string;
  hashtags: string[];
  createdAt: string;
  scheduledAt: string | null;
  videoDeleted: boolean;
  targets: TargetView[];
  suggestions: SuggestedTextView[];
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
  const targets: TargetView[] = post.targets.map((t) => {
    const f = (t.fields && typeof t.fields === "object" ? t.fields : {}) as Record<string, unknown>;
    const ttMode = t.platform === "TIKTOK" && (f.mode === "inbox" || f.mode === "direct") ? f.mode : undefined;
    return {
      id: t.id,
      platform: t.platform,
      status: t.status,
      progress: t.progress,
      url: t.url,
      errorMessage: t.errorMessage,
      publishedAt: t.publishedAt?.toISOString() ?? null,
      ...(ttMode ? { mode: ttMode } : {}),
      ...(ttMode === "inbox" && typeof f.caption === "string" ? { caption: f.caption } : {}),
      textPreview: formatTargetPreview(t.platform, f),
    };
  });

  return {
    id: post.id,
    title: post.title,
    description: post.description,
    hashtags: post.hashtags,
    createdAt: post.createdAt.toISOString(),
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    videoDeleted: Boolean(post.videoDeletedAt),
    targets,
    suggestions: buildSuggestions(
      { title: post.title, description: post.description, hashtags: post.hashtags },
      targets.map((t) => t.platform),
    ),
  };
}

export const isActive = (p: PostView) => p.targets.some((t) => t.status === "PENDING" || t.status === "UPLOADING");
