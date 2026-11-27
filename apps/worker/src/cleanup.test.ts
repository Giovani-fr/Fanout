import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanupAfterPublish, isDue, runSweep, safeUnlink, type CleanupPost, type CleanupStore } from "./cleanup";

const exists = (p: string) => access(p).then(() => true, () => false);
const NOW = new Date("2026-11-27T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

async function setup(post: Partial<CleanupPost> = {}, stale: { id: string; tmpPath: string }[] = []) {
  const root = await mkdtemp(path.join(tmpdir(), "fanout-clean-"));
  await mkdir(path.join(root, "videos"));
  const video = path.join(root, "videos", "v1.mp4");
  await writeFile(video, "video");
  const p: CleanupPost = { id: "p1", videoPath: video, policy: "NOW", afterDays: 7, allPublished: true, lastPublishedAt: NOW, ...post };
  const deleted: string[] = [];
  const aborted: string[] = [];
  const store: CleanupStore = {
    getPost: async () => p,
    listCandidates: async () => [p],
    markVideoDeleted: async (id) => void deleted.push(id),
    listStaleUploads: async () => stale,
    markUploadAborted: async (id) => void aborted.push(id),
  };
  return { root, video, deps: { store, uploadRoot: root, now: () => NOW }, deleted, aborted, p };
}

test("NOW: deletes right after every platform published", async () => {
  const s = await setup();
  assert.equal(await cleanupAfterPublish("p1", s.deps), true);
  assert.equal(await exists(s.video), false);
  assert.deepEqual(s.deleted, ["p1"]);
});

test("keeps the video while any platform has not published (failed ones can be retried)", async () => {
  const s = await setup({ allPublished: false });
  assert.equal(await cleanupAfterPublish("p1", s.deps), false);
  assert.equal(await exists(s.video), true);
});

test("AFTER_DAYS waits for the delay, then the sweep deletes", async () => {
  const early = await setup({ policy: "AFTER_DAYS", afterDays: 7, lastPublishedAt: day(-3) });
  assert.equal(await runSweep(early.deps), 0);
  assert.equal(await exists(early.video), true);

  const due = await setup({ policy: "AFTER_DAYS", afterDays: 7, lastPublishedAt: day(-8) });
  assert.equal(await runSweep(due.deps), 1);
  assert.equal(await exists(due.video), false);
});

test("NEVER keeps the file forever", async () => {
  const s = await setup({ policy: "NEVER", lastPublishedAt: day(-400) });
  assert.equal(isDue(s.p, NOW), false);
  assert.equal(await runSweep(s.deps), 0);
  assert.equal(await exists(s.video), true);
});

test("a file that is already gone still gets marked as deleted", async () => {
  const s = await setup();
  await safeUnlink(s.video, s.root);
  assert.equal(await cleanupAfterPublish("p1", s.deps), true);
  assert.deepEqual(s.deleted, ["p1"]);
});

test("never deletes anything outside the upload directory", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "fanout-outside-"));
  const precious = path.join(outside, "precious.mp4");
  await writeFile(precious, "keep me");
  const s = await setup({ videoPath: precious });
  assert.equal(await cleanupAfterPublish("p1", s.deps), false);
  assert.equal(await exists(precious), true);
  assert.deepEqual(s.deleted, []);
  // path tricks do not escape either
  assert.equal(await safeUnlink(path.join(s.root, "..", path.basename(outside), "precious.mp4"), s.root), false);
  assert.equal(await exists(precious), true);
});

test("sweep removes abandoned uploads", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fanout-stale-"));
  await mkdir(path.join(root, "tmp"));
  const part = path.join(root, "tmp", "u1.part");
  await writeFile(part, "partial");
  const s = await setup({ policy: "NEVER" }, [{ id: "u1", tmpPath: part }]);
  s.deps.uploadRoot = root;
  assert.equal(await runSweep(s.deps), 1);
  assert.equal(await exists(part), false);
  assert.deepEqual(s.aborted, ["u1"]);
});
