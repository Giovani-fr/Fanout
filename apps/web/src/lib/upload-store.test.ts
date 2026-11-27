import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extensionFor, parseContentRange, writeChunk } from "./upload-store";

const stream = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(new TextEncoder().encode(p));
      c.close();
    },
  });

test("chunks are written at the right offsets (resume)", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanout-"));
  const file = path.join(dir, "v.part");
  await writeFile(file, "");
  assert.equal(await writeChunk(file, 0, stream("hello ", "wor"), 100), 9);
  assert.equal(await writeChunk(file, 9, stream("ld"), 100), 2);
  assert.equal(await readFile(file, "utf8"), "hello world");
  // Re-sending a chunk from an earlier offset overwrites instead of corrupting.
  await writeChunk(file, 6, stream("WORLD"), 100);
  assert.equal(await readFile(file, "utf8"), "hello WORLD");
});

test("oversized chunk is rejected", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fanout-"));
  const file = path.join(dir, "v.part");
  await writeFile(file, "");
  await assert.rejects(writeChunk(file, 0, stream("x".repeat(50)), 10));
});

test("Content-Range parsing", () => {
  assert.deepEqual(parseContentRange("bytes 0-1023/4096"), { start: 0, end: 1023, total: 4096 });
  assert.equal(parseContentRange("bytes 5-1/10"), null);
  assert.equal(parseContentRange("bytes 0-10/10"), null);
  assert.equal(parseContentRange(null), null);
  assert.equal(parseContentRange("garbage"), null);
});

test("extension comes from the name, falls back to the mime type", () => {
  assert.equal(extensionFor("video/mp4", "Receita.MP4"), ".mp4");
  assert.equal(extensionFor("video/quicktime", "noext"), ".mov");
  assert.equal(extensionFor("video/x-unknown", "../../etc/passwd"), ".bin");
});
