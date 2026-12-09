// The media service tested against an in-memory token store and temp files. No Redis, no Meta.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMediaGrant, memoryGrantStore, newMediaToken } from "@fanout/core/media";
import { createMediaServer, isInside, parseRange } from "./server";

const CONTENT = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz"); // 36 bytes
let root: string;
let video: string;
let server: Server;
let base: string;
let clock = 1_000_000;
const store = memoryGrantStore(() => clock);
const logs: string[] = [];

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "fanout-media-"));
  await mkdir(path.join(root, "videos"));
  video = path.join(root, "videos", "v1.mp4");
  await writeFile(video, CONTENT);
  server = createMediaServer({ store, uploadRoot: root, log: (l) => logs.push(l) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await rm(root, { recursive: true, force: true });
});

const grant = (over = {}, limits = { ttlSeconds: 3600, maxRequests: 30 }) =>
  createMediaGrant(store, { path: video, mime: "video/mp4", size: CONTENT.length, ...over }, limits, clock);

test("serves the whole file with the right headers", async () => {
  const { token } = await grant();
  const res = await fetch(`${base}/media/${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "video/mp4");
  assert.equal(res.headers.get("accept-ranges"), "bytes");
  assert.equal(res.headers.get("content-length"), "36");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), CONTENT);
});

test("HEAD returns the headers without a body", async () => {
  const { token } = await grant();
  const res = await fetch(`${base}/media/${token}`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-length"), "36");
  assert.equal((await res.arrayBuffer()).byteLength, 0);
});

test("Range: start-end, open end and suffix", async () => {
  const { token } = await grant();
  const a = await fetch(`${base}/media/${token}`, { headers: { range: "bytes=2-5" } });
  assert.equal(a.status, 206);
  assert.equal(a.headers.get("content-range"), "bytes 2-5/36");
  assert.equal(await a.text(), "2345");

  const b = await fetch(`${base}/media/${token}`, { headers: { range: "bytes=30-" } });
  assert.equal(await b.text(), "uvwxyz");

  const c = await fetch(`${base}/media/${token}`, { headers: { range: "bytes=-4" } });
  assert.equal(c.headers.get("content-range"), "bytes 32-35/36");
  assert.equal(await c.text(), "wxyz");
});

test("Range past the end answers 416 with the file size", async () => {
  const { token } = await grant();
  const res = await fetch(`${base}/media/${token}`, { headers: { range: "bytes=100-200" } });
  assert.equal(res.status, 416);
  assert.equal(res.headers.get("content-range"), "bytes */36");
});

test("parseRange edge cases", () => {
  assert.equal(parseRange(undefined, 10), "full");
  assert.equal(parseRange("bytes=0-1,4-5", 10), "full", "multi-range falls back to the full file");
  assert.equal(parseRange("items=0-1", 10), "full");
  assert.deepEqual(parseRange("bytes=0-999", 10), { start: 0, end: 9 }, "end is clamped");
  assert.deepEqual(parseRange("bytes=-100", 10), { start: 0, end: 9 }, "suffix larger than the file");
  assert.equal(parseRange("bytes=5-2", 10), "unsatisfiable");
  assert.equal(parseRange("bytes=-0", 10), "unsatisfiable");
});

test("the token is the only thing that opens a video: everything else is 404", async () => {
  for (const p of ["/", "/api/health", "/accounts", "/login", "/robots.txt.bak", "/sitemap.xml", "/media", "/media/", "/media/short", `/media/${newMediaToken()}`, "/../etc/passwd", "/media/../../etc/passwd"]) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.status, 404, `${p} should be 404`);
  }
});

test("GET /robots.txt allows /media/ and disallows everything else", async () => {
  const res = await fetch(`${base}/robots.txt`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  const body = await res.text();
  assert.equal(body, "User-agent: *\nAllow: /media/\nDisallow: /\n");
  assert.equal(res.headers.get("content-length"), String(Buffer.byteLength(body, "utf8")));
});

test("HEAD /robots.txt returns headers with Content-Length and no body", async () => {
  const expected = "User-agent: *\nAllow: /media/\nDisallow: /\n";
  const res = await fetch(`${base}/robots.txt`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("content-length"), String(Buffer.byteLength(expected, "utf8")));
  assert.equal((await res.arrayBuffer()).byteLength, 0);
});

test("POST /robots.txt is rejected with 405", async () => {
  const res = await fetch(`${base}/robots.txt`, { method: "POST", body: "x" });
  assert.equal(res.status, 405);
});

test("only GET and HEAD are allowed", async () => {
  const { token } = await grant();
  const res = await fetch(`${base}/media/${token}`, { method: "POST", body: "x" });
  assert.equal(res.status, 405);
});

test("the request cap counts HEAD and Range too, then the link stops working", async () => {
  const { token } = await grant({}, { ttlSeconds: 3600, maxRequests: 3 });
  assert.equal((await fetch(`${base}/media/${token}`, { method: "HEAD" })).status, 200);
  assert.equal((await fetch(`${base}/media/${token}`, { headers: { range: "bytes=0-3" } })).status, 206);
  assert.equal((await fetch(`${base}/media/${token}`)).status, 200);
  assert.equal((await fetch(`${base}/media/${token}`)).status, 404);
});

test("the link expires", async () => {
  const { token } = await grant({}, { ttlSeconds: 60, maxRequests: 30 });
  assert.equal((await fetch(`${base}/media/${token}`, { method: "HEAD" })).status, 200);
  clock += 61_000;
  assert.equal((await fetch(`${base}/media/${token}`, { method: "HEAD" })).status, 404);
});

test("a revoked link stops working at once", async () => {
  const { token } = await grant();
  await store.revoke(token);
  assert.equal((await fetch(`${base}/media/${token}`)).status, 404);
});

test("a grant that points outside the upload directory is refused", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "fanout-outside-"));
  const secret = path.join(outside, "secret.mp4");
  await writeFile(secret, "private");
  const { token } = await grant({ path: secret });
  assert.equal((await fetch(`${base}/media/${token}`)).status, 404);
  const sneaky = await grant({ path: path.join(root, "..", path.basename(outside), "secret.mp4") });
  assert.equal((await fetch(`${base}/media/${sneaky.token}`)).status, 404);
  await rm(outside, { recursive: true, force: true });
});

test("a file that was removed gives 404", async () => {
  const gone = path.join(root, "videos", "gone.mp4");
  const { token } = await grant({ path: gone });
  assert.equal((await fetch(`${base}/media/${token}`)).status, 404);
});

test("the optional .mp4 suffix works and a non-video type is served as a plain download", async () => {
  const { token } = await grant({ mime: "text/html" });
  const res = await fetch(`${base}/media/${token}.mp4`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
});

test("logs one short redacted line per /media/* request (200 and 404) and never contains the token", async () => {
  const start = logs.length;
  const { token } = await grant();
  const missing = newMediaToken();
  assert.equal((await fetch(`${base}/media/${token}`)).status, 200);
  assert.equal((await fetch(`${base}/media/${missing}`)).status, 404);
  const recent = logs.slice(start);
  assert.equal(recent.length, 2);
  assert.match(recent[0]!, /^GET \/media\/<redacted> -> 200 /);
  assert.match(recent[1]!, /^GET \/media\/<redacted> -> 404$/);
  assert.ok(logs.every((l) => !l.includes(token) && !l.includes(missing)));
});

test("isInside", () => {
  assert.equal(isInside("/data/uploads", "/data/uploads/videos/a.mp4"), true);
  assert.equal(isInside("/data/uploads", "/data/uploads"), false);
  assert.equal(isInside("/data/uploads", "/data/uploads/../x"), false);
  assert.equal(isInside("/data/uploads", "/data/uploads2/a.mp4"), false);
});
