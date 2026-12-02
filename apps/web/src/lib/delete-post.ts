import { getPublishQueue, prisma, safeUnlink } from "@fanout/core";
import { uploadDir } from "./upload-store";

export interface DeletablePost {
  id: string;
  videoPath: string | null;
  videoDeletedAt: Date | null;
  uploadId: string | null;
  upload: { id: string; tmpPath: string } | null;
  targets: { id: string; status: "PENDING" | "UPLOADING" | "PUBLISHED" | "ERROR" }[];
}

export interface DeletePostStore {
  findPost(postId: string): Promise<DeletablePost | null>;
  deletePost(postId: string, uploadId: string | null): Promise<void>;
}

export interface PendingJob {
  data?: { targetId?: string };
  remove(): Promise<void>;
}

export interface DeletePostQueue {
  getJobs(types: ("waiting" | "delayed")[]): Promise<PendingJob[]>;
}

export interface DeletePostDeps {
  store: DeletePostStore;
  queue: DeletePostQueue;
  uploadRoot: string;
  unlink?: typeof safeUnlink;
  warn?: (msg: string) => void;
}

export type DeletePostResult =
  | { ok: true; removedJobs: number }
  | { ok: false; status: 404 | 409; error: string };

export const prismaDeletePostStore: DeletePostStore = {
  async findPost(postId) {
    return prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        videoPath: true,
        videoDeletedAt: true,
        uploadId: true,
        upload: { select: { id: true, tmpPath: true } },
        targets: { select: { id: true, status: true } },
      },
    });
  },
  async deletePost(postId, uploadId) {
    await prisma.$transaction(async (tx) => {
      await tx.post.delete({ where: { id: postId } });
      if (uploadId) {
        await tx.upload.deleteMany({ where: { id: uploadId } });
      }
    });
  },
};

function defaultDeps(): DeletePostDeps {
  return {
    store: prismaDeletePostStore,
    queue: getPublishQueue(),
    uploadRoot: uploadDir(),
  };
}

/**
 * Deletes a post from Fanout's history, removes any queued jobs for its targets,
 * and cleans up its local video files inside `uploadRoot`.
 */
export async function deletePost(postId: string, deps: DeletePostDeps = defaultDeps()): Promise<DeletePostResult> {
  const post = await deps.store.findPost(postId);
  if (!post) return { ok: false, status: 404, error: "Post not found." };

  if (post.targets.some((t) => t.status === "UPLOADING")) {
    return {
      ok: false,
      status: 409,
      error: "Cannot delete a post while a video is still uploading. Wait until it finishes or fails.",
    };
  }

  const warn = deps.warn ?? ((m: string) => console.warn(m));
  const unlinkFile = deps.unlink ?? safeUnlink;
  const targetIds = new Set(post.targets.map((t) => t.id));
  const hasPending = post.targets.some((t) => t.status === "PENDING");
  let removedJobs = 0;

  if (targetIds.size > 0) {
    try {
      const jobs = await deps.queue.getJobs(["waiting", "delayed"]);
      for (const job of jobs) {
        const targetId = job.data?.targetId;
        if (!targetId || !targetIds.has(targetId)) continue;
        try {
          await job.remove();
          removedJobs++;
        } catch (e) {
          warn(`[posts] could not remove queued job for target ${targetId}: ${e instanceof Error ? e.message : e}`);
        }
      }
    } catch (e) {
      warn(
        `[posts] could not reach the queue while deleting post ${post.id}${hasPending ? " (had pending targets)" : ""}: ${
          e instanceof Error ? e.message : e
        }`,
      );
    }
  }

  const filePaths = new Set<string>();
  if (!post.videoDeletedAt && post.videoPath) filePaths.add(post.videoPath);
  if (post.upload?.tmpPath) filePaths.add(post.upload.tmpPath);
  for (const filePath of filePaths) {
    await unlinkFile(filePath, deps.uploadRoot);
  }

  await deps.store.deletePost(post.id, post.uploadId);
  return { ok: true, removedJobs };
}
