// Tests the resumable-upload protocol against a LOCAL fake server. Never touches Google.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createYouTubeAdapter, UPLOAD_CHUNK_BYTES } from "./youtube";
import { PlatformError } from "./types";

let server: Server;
const received: { range: string; bytes: number }[] = [];
let initBody: { snippet?: { title?: string }; status?: { privacyStatus?: string } } = {};
let failNextChunk = true;
let stored = 0;

function start(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.method === "POST" && req.url?.startsWith("/upload")) {
        initBody = JSON.parse(body.toString());
        res.writeHead(200, { location: `${base}/session/1` }).end();
        return;
      }
      const range = String(req.headers["content-range"]);
      const status = /^bytes \*\/(\d+)$/.exec(range);
      if (status) {
        const headers: Record<string, string> = stored ? { range: `bytes=0-${stored - 1}` } : {};
        res.writeHead(308, headers).end();
        return;
      }
      if (failNextChunk) {
        failNextChunk = false;
        res.writeHead(503).end();
        return;
      }
      received.push({ range, bytes: body.length });
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!;
      stored = Number(m[2]) + 1;
      if (stored === Number(m[3])) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "fake-video-id" }));
      } else {
        res.writeHead(308, { range: `bytes=0-${stored - 1}` }).end();
      }
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

after(() => server?.close());

test("uploads in chunks, resumes after a 503 and returns the video link", async () => {
  const base = await start();
  const { adapter } = createYouTubeAdapter({
    auth: `${base}/auth`,
    token: `${base}/token`,
    revoke: `${base}/revoke`,
    api: `${base}/api`,
    upload: `${base}/upload`,
  });

  const dir = await mkdtemp(path.join(tmpdir(), "fanout-yt-"));
  const file = path.join(dir, "video.mp4");
  const size = UPLOAD_CHUNK_BYTES + 1024; // two chunks
  await writeFile(file, Buffer.alloc(size, 1));

  const progress: number[] = [];
  const result = await adapter.publish({
    tokens: { accessToken: "token", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] },
    videoPath: file,
    fields: { title: "Recipe tutorial", description: "d", tags: ["a"], privacy: "private" },
    onProgress: (p) => progress.push(p),
  });

  assert.equal(result.externalId, "fake-video-id");
  assert.equal(result.url, "https://www.youtube.com/watch?v=fake-video-id");
  assert.equal(initBody.snippet?.title, "Recipe tutorial");
  assert.equal(initBody.status?.privacyStatus, "private"); // always sent explicitly
  assert.deepEqual(received.map((r) => r.bytes), [UPLOAD_CHUNK_BYTES, 1024]);
  assert.equal(progress.at(-1), 100);
});

test("missing video file gives a readable permanent error", async () => {
  const { adapter } = createYouTubeAdapter();
  await assert.rejects(
    adapter.publish({
      tokens: { accessToken: "t", refreshToken: "r", expiresAt: new Date(Date.now() + 3_600_000), scopes: [] },
      videoPath: path.join(tmpdir(), "does-not-exist.mp4"),
      fields: { title: "x" },
    }),
    (e: unknown) => e instanceof PlatformError && e.code === "video_missing" && !e.retryable,
  );
});
