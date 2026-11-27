import { unlink } from "node:fs/promises";
import path from "node:path";

export type CleanupPolicyName = "NOW" | "AFTER_DAYS" | "NEVER";

export interface CleanupPost {
  id: string;
  videoPath: string | null;
  policy: CleanupPolicyName;
  afterDays: number;
  /** True only when every selected platform has published. A failed one keeps the file so it can be retried. */
  allPublished: boolean;
  lastPublishedAt: Date | null;
}

export interface StaleUpload {
  id: string;
  tmpPath: string;
}

export interface CleanupStore {
  getPost(postId: string): Promise<CleanupPost | null>;
  /** Posts whose video still exists and whose policy is not NEVER. */
  listCandidates(): Promise<CleanupPost[]>;
  markVideoDeleted(postId: string): Promise<void>;
  /** Unfinished uploads and finished uploads that never became a post, older than the given dates. */
  listStaleUploads(receivingBefore: Date, orphanBefore: Date): Promise<StaleUpload[]>;
  markUploadAborted(uploadId: string): Promise<void>;
}

export interface CleanupDeps {
  store: CleanupStore;
  /** Files outside this directory are never touched. */
  uploadRoot: string;
  now?(): Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes `file` only if it is inside `root`. A missing file counts as deleted. */
export async function safeUnlink(file: string, root: string): Promise<boolean> {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    console.warn(`[cleanup] refusing to delete outside the upload directory: ${file}`);
    return false;
  }
  try {
    await unlink(resolved);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return true;
}

export function isDue(post: CleanupPost, now: Date): boolean {
  if (!post.videoPath || post.policy === "NEVER" || !post.allPublished) return false;
  if (post.policy === "NOW") return true;
  const base = post.lastPublishedAt ?? now;
  return now.getTime() >= base.getTime() + post.afterDays * DAY_MS;
}

/** Deletes the video if the policy says it is time. Returns true when the file was removed. */
export async function cleanupPostIfDue(post: CleanupPost, deps: CleanupDeps): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  if (!post.videoPath || !isDue(post, now)) return false;
  if (!(await safeUnlink(post.videoPath, deps.uploadRoot))) return false;
  await deps.store.markVideoDeleted(post.id);
  console.log(`[cleanup] deleted the video of post ${post.id}`);
  return true;
}

/** Called right after a publication succeeds (covers the "right away" policy). */
export async function cleanupAfterPublish(postId: string, deps: CleanupDeps): Promise<boolean> {
  const post = await deps.store.getPost(postId);
  return post ? cleanupPostIfDue(post, deps) : false;
}

/** Periodic sweep: "after N days" policy plus abandoned uploads. Returns how many files were removed. */
export async function runSweep(deps: CleanupDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  let removed = 0;

  for (const post of await deps.store.listCandidates()) {
    if (await cleanupPostIfDue(post, deps)) removed++;
  }

  const stale = await deps.store.listStaleUploads(new Date(now.getTime() - DAY_MS), new Date(now.getTime() - 2 * DAY_MS));
  for (const u of stale) {
    if (await safeUnlink(u.tmpPath, deps.uploadRoot)) {
      await deps.store.markUploadAborted(u.id);
      removed++;
    }
  }
  return removed;
}
