import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deletePost, type DeletablePost, type DeletePostDeps, type DeletePostQueue, type DeletePostStore, type PendingJob } from "./delete-post";

const exists = (p: string) => access(p).then(() => true, () => false);

async function makeFixture(
  overrides: Partial<DeletablePost> = {},
  queueJobs: { id: string; targetId?: string }[] = [],
  queueError?: Error,
) {
  const root = await mkdtemp(path.join(tmpdir(), "fanout-delpost-"));
  await mkdir(path.join(root, "videos"), { recursive: true });
  await mkdir(path.join(root, "tmp"), { recursive: true });
  const video = path.join(root, "videos", "v1.mp4");
  await writeFile(video, "video-bytes");

  const post: DeletablePost = {
    id: "p1",
    videoPath: video,
    videoDeletedAt: null,
    uploadId: "u1",
    upload: { id: "u1", tmpPath: video },
    targets: [{ id: "t1", status: "PUBLISHED" }],
    ...overrides,
  };

  const deletedPosts: { postId: string; uploadId: string | null }[] = [];
  const removedJobIds: string[] = [];
  const warnings: string[] = [];

  const store: DeletePostStore = {
    findPost: async (id) => (id === post.id ? post : null),
    deletePost: async (postId, uploadId) => {
      deletedPosts.push({ postId, uploadId });
    },
  };

  const queue: DeletePostQueue = {
    getJobs: async () => {
      if (queueError) throw queueError;
      return queueJobs.map<PendingJob>((j) => ({
        data: j.targetId !== undefined ? { targetId: j.targetId } : undefined,
        remove: async () => {
          removedJobIds.push(j.id);
        },
      }));
    },
  };

  const deps: DeletePostDeps = {
    store,
    queue,
    uploadRoot: root,
    warn: (m) => warnings.push(m),
  };

  return { root, video, post, deps, deletedPosts, removedJobIds, warnings };
}

test("returns 404 when the post does not exist", async () => {
  const f = await makeFixture();
  const res = await deletePost("missing", f.deps);
  assert.deepEqual(res, { ok: false, status: 404, error: "Post not found." });
  assert.equal(await exists(f.video), true);
  assert.deepEqual(f.deletedPosts, []);
});

test("returns 409 when any target is UPLOADING and leaves files and DB untouched", async () => {
  const f = await makeFixture({
    targets: [
      { id: "t1", status: "PUBLISHED" },
      { id: "t2", status: "UPLOADING" },
    ],
  });
  const res = await deletePost("p1", f.deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.status, 409);
  assert.equal(await exists(f.video), true);
  assert.deepEqual(f.deletedPosts, []);
});

test("deletes video inside UPLOAD_DIR, upload tmpPath, and removes post + upload records", async () => {
  const f = await makeFixture();
  const extraTmp = path.join(f.root, "tmp", "u1.part");
  await writeFile(extraTmp, "part-bytes");
  f.post.upload = { id: "u1", tmpPath: extraTmp };

  const res = await deletePost("p1", f.deps);
  assert.deepEqual(res, { ok: true, removedJobs: 0 });
  assert.equal(await exists(f.video), false);
  assert.equal(await exists(extraTmp), false);
  assert.deepEqual(f.deletedPosts, [{ postId: "p1", uploadId: "u1" }]);
});

test("refuses to delete files outside UPLOAD_DIR (including path traversal)", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "fanout-outside-"));
  const precious = path.join(outside, "keep.mp4");
  await writeFile(precious, "keep");

  const f = await makeFixture({ videoPath: precious });
  f.post.upload = { id: "u1", tmpPath: path.join(f.root, "..", path.basename(outside), "keep.mp4") };

  const res = await deletePost("p1", f.deps);
  assert.deepEqual(res, { ok: true, removedJobs: 0 });
  assert.equal(await exists(precious), true);
  assert.deepEqual(f.deletedPosts, [{ postId: "p1", uploadId: "u1" }]);
});

test("removes only waiting/delayed jobs belonging to the post targets", async () => {
  const f = await makeFixture(
    {
      targets: [
        { id: "t1", status: "PENDING" },
        { id: "t2", status: "ERROR" },
      ],
    },
    [
      { id: "j1", targetId: "t1" },
      { id: "j2", targetId: "other-target" },
      { id: "j3", targetId: "t2" },
    ],
  );

  const res = await deletePost("p1", f.deps);
  assert.deepEqual(res, { ok: true, removedJobs: 2 });
  assert.deepEqual(f.removedJobIds, ["j1", "j3"]);
  assert.deepEqual(f.deletedPosts, [{ postId: "p1", uploadId: "u1" }]);
});

test("logs a warning and still deletes when the queue is unreachable", async () => {
  const f = await makeFixture(
    { targets: [{ id: "t1", status: "PUBLISHED" }] },
    [],
    new Error("Redis connection refused"),
  );

  const res = await deletePost("p1", f.deps);
  assert.deepEqual(res, { ok: true, removedJobs: 0 });
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0]!, /Redis connection refused/);
  assert.equal(await exists(f.video), false);
  assert.deepEqual(f.deletedPosts, [{ postId: "p1", uploadId: "u1" }]);
});
