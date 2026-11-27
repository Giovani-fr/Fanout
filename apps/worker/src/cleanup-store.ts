import { prisma } from "@fanout/core";
import type { CleanupPost, CleanupStore } from "./cleanup";

type PostWithTargets = {
  id: string;
  videoPath: string | null;
  cleanupPolicy: CleanupPost["policy"];
  cleanupAfterDays: number;
  targets: { status: string; publishedAt: Date | null }[];
};

function toCleanupPost(p: PostWithTargets): CleanupPost {
  const published = p.targets.filter((t) => t.status === "PUBLISHED");
  const dates = published.map((t) => t.publishedAt?.getTime() ?? 0);
  return {
    id: p.id,
    videoPath: p.videoPath,
    policy: p.cleanupPolicy,
    afterDays: p.cleanupAfterDays,
    allPublished: p.targets.length > 0 && published.length === p.targets.length,
    lastPublishedAt: dates.length ? new Date(Math.max(...dates)) : null,
  };
}

const include = { targets: { select: { status: true, publishedAt: true } } } as const;

export const prismaCleanupStore: CleanupStore = {
  async getPost(id) {
    const p = await prisma.post.findUnique({ where: { id }, include });
    return p && !p.videoDeletedAt ? toCleanupPost(p) : null;
  },

  async listCandidates() {
    const posts = await prisma.post.findMany({
      where: { videoDeletedAt: null, videoPath: { not: null }, cleanupPolicy: { not: "NEVER" } },
      include,
    });
    return posts.map(toCleanupPost);
  },

  async markVideoDeleted(id) {
    await prisma.post.update({ where: { id }, data: { videoDeletedAt: new Date() } });
  },

  async listStaleUploads(receivingBefore, orphanBefore) {
    const uploads = await prisma.upload.findMany({
      where: {
        OR: [
          { status: "RECEIVING", updatedAt: { lt: receivingBefore } },
          { status: "COMPLETE", post: { is: null }, updatedAt: { lt: orphanBefore } },
        ],
      },
      select: { id: true, tmpPath: true },
    });
    return uploads.filter((u) => u.tmpPath);
  },

  async markUploadAborted(id) {
    await prisma.upload.update({ where: { id }, data: { status: "ABORTED" } });
  },
};
