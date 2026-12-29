// Instagram Reels publishing tested against a LOCAL fake of Graph + rupload. Nothing here reaches Instagram.
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInstagramAdapter, createMediaUrlProvider, type InstagramOptions } from "./instagram";
import { memoryGrantStore } from "../media-token";
import type { PublishInput } from "./types";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: Buffer };
type Reply = { status?: number; json?: unknown; destroy?: boolean };

let server: Server;
let base: string;
let dir: string;
let video: string;
let videoSize: number;
const calls: Call[] = [];
let route: (c: Call) => Reply = () => ({ status: 404, json: {} });

function box(type: string, payload: number): Buffer {
  const b = Buffer.alloc(8 + payload);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, "latin1");
  return b;
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fanout-ig-"));
  video = path.join(dir, "reel.mp4");
  const bytes = Buffer.concat([box("ftyp", 8), box("moov", 8), box("mdat", 200_000)]);
  videoSize = bytes.length;
  await writeFile(video, bytes);

  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const call = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) };
      calls.push(call);
      const out = route(call);
      if (out.destroy) return void req.socket.destroy();
      res.writeHead(out.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(out.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  process.env.META_APP_ID = "meta-app-id";
  process.env.META_APP_SECRET = "meta-app-secret";
  delete process.env.INSTAGRAM_API_VERSION;
  delete process.env.INSTAGRAM_UPLOAD_MODE;
  delete process.env.INSTAGRAM_RUPLOAD_MAX_MB;
  delete process.env.MEDIA_PUBLIC_URL;
});

const sleeps: number[] = [];
const adapter = (maxPolls = 5, extra: Partial<InstagramOptions> = {}) =>
  createInstagramAdapter(
    { auth: `${base}/dialog/oauth`, graph: base, rupload: base },
    { pollIntervalMs: 60_000, maxPolls, sleep: async (ms) => void sleeps.push(ms), ...extra },
  );

const form = (c: Call) => new URLSearchParams(c.body.toString());
const containers = () => calls.filter((c) => c.method === "POST" && c.path === "/v27.0/IG1/media");
const find = (method: string, startsWith: string) => calls.filter((c) => c.method === method && c.path.startsWith(startsWith));

interface Plan {
  statuses?: unknown[]; // container status replies, consumed in order (the last one repeats)
  uploadReply?: Reply;
  publishReply?: Reply;
  permalinkReply?: Reply;
  createReply?: Reply;
  createUri?: string;
}

function plan(p: Plan = {}) {
  const statuses = [...(p.statuses ?? [{ status_code: "FINISHED" }])];
  route = (c) => {
    if (c.method === "POST" && c.path === "/v27.0/IG1/media") {
      return p.createReply ?? { json: { id: "C1", uri: p.createUri ?? `${base}/ig-api-upload/v27.0/C1` } };
    }
    if (c.method === "POST" && c.path.startsWith("/ig-api-upload/")) return p.uploadReply ?? { json: { success: true, message: "Upload successful." } };
    if (c.method === "GET" && c.path.startsWith("/v27.0/C1?")) return { json: statuses.length > 1 ? statuses.shift() : statuses[0] };
    if (c.method === "POST" && c.path === "/v27.0/IG1/media_publish") return p.publishReply ?? { json: { id: "M1" } };
    if (c.method === "GET" && c.path.startsWith("/v27.0/M1?")) return p.permalinkReply ?? { json: { permalink: "https://www.instagram.com/reel/abc/" } };
    return { status: 404, json: { error: { message: "unexpected call " + c.path } } };
  };
}

function input(extra: Partial<PublishInput> = {}): PublishInput {
  return {
    tokens: { accessToken: "suat-token", refreshToken: null, expiresAt: null, scopes: [] },
    videoPath: video,
    fields: { caption: "Quick recipe #dinner" },
    accountExternalId: "IG1",
    ...extra,
  };
}

test("publishes a Reel: container, one rupload request with the bytes, status, media_publish, permalink", async () => {
  plan({ statuses: [{ status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }] });
  sleeps.length = 0;
  const refs: (string | null)[] = [];
  const progress: number[] = [];
  const result = await adapter().publish(input({ onRemoteRef: (r) => void refs.push(r), onProgress: (p) => void progress.push(p) }));

  assert.deepEqual(result, { externalId: "M1", url: "https://www.instagram.com/reel/abc/" });
  assert.deepEqual(refs, ["C1"], "the container is saved right after it is created");

  const create = form(calls[0]);
  assert.equal(create.get("media_type"), "REELS");
  assert.equal(create.get("upload_type"), "resumable");
  assert.equal(create.get("caption"), "Quick recipe #dinner");

  const [up] = find("POST", "/ig-api-upload/");
  assert.equal(up.path, "/ig-api-upload/v27.0/C1");
  assert.equal(up.headers.authorization, "OAuth suat-token", "rupload uses the OAuth scheme");
  assert.equal(up.headers["content-type"], "application/octet-stream", "rupload sends octet-stream content-type");
  assert.equal(up.headers.offset, "0");
  assert.equal(up.headers.file_size, String(videoSize));
  assert.equal(up.body.length, videoSize, "the whole file arrives in one request");

  assert.equal(find("GET", "/v27.0/C1?").length, 2, "polled until FINISHED");
  assert.deepEqual(sleeps, [60_000], "one pause of a minute between the two checks");
  assert.equal(form(find("POST", "/v27.0/IG1/media_publish")[0]).get("creation_id"), "C1");

  assert.equal(progress.at(-1), 100);
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]), "progress never goes backwards");
});

test("the token travels in headers, never in a URL", async () => {
  plan();
  await adapter().publish(input());
  for (const c of calls) assert.ok(!c.path.includes("suat-token") && !c.path.includes("access_token"), c.path);
  assert.ok(containers()[0].headers.authorization?.startsWith("Bearer "));
});

test("the caption is cut to 2200 characters", async () => {
  plan();
  await adapter().publish(input({ fields: { caption: "x".repeat(5000) } }));
  assert.ok((form(calls[0]).get("caption") ?? "").length <= 2200);
});

test("an upload address on another host is ignored: the token only goes to the rupload host", async () => {
  plan({ createUri: "https://evil.example/steal" });
  await adapter().publish(input());
  assert.equal(find("POST", "/ig-api-upload/").length, 1);
  assert.equal(find("POST", "/ig-api-upload/")[0].path, "/ig-api-upload/v27.0/C1");
});

test("an invalid video fails before any request to Instagram", async () => {
  plan();
  const bad = path.join(dir, "moov-at-end.mp4");
  await writeFile(bad, Buffer.concat([box("ftyp", 8), box("mdat", 100), box("moov", 8)]));
  await assert.rejects(adapter().publish(input({ videoPath: bad })), (e: { code?: string; message: string; retryable?: boolean }) => e.code === "video_invalid" && /faststart/.test(e.message) && !e.retryable);
  assert.equal(calls.length, 0);
});

test("processing that does not finish in 5 checks is retryable and keeps the container", async () => {
  plan({ statuses: [{ status_code: "IN_PROGRESS" }] });
  const refs: (string | null)[] = [];
  await assert.rejects(adapter(3).publish(input({ onRemoteRef: (r) => void refs.push(r) })), (e: { code?: string; retryable?: boolean }) => e.code === "processing_timeout" && e.retryable === true);
  assert.equal(find("GET", "/v27.0/C1?").length, 3);
  assert.deepEqual(refs, ["C1"], "the reference is not cleared");
  assert.equal(find("POST", "/v27.0/IG1/media_publish").length, 0);
});

test("a processing error is permanent and carries Instagram's explanation", async () => {
  plan({ statuses: [{ status_code: "ERROR", status: "Error: video format not supported" }] });
  await assert.rejects(adapter().publish(input()), (e: { code?: string; message: string; retryable?: boolean }) => e.code === "instagram_processing_failed" && /not supported/.test(e.message) && !e.retryable);
});

test("retry with a finished container goes straight to publishing: no new container, no upload", async () => {
  plan({ statuses: [{ status_code: "FINISHED", video_status: { uploading_phase: { status: "complete" } } }] });
  const result = await adapter().publish(input({ remoteRef: "C1" }));
  assert.equal(result.externalId, "M1");
  assert.equal(containers().length, 0);
  assert.equal(find("POST", "/ig-api-upload/").length, 0);
});

test("retry after an interrupted upload resumes from the bytes Instagram already has", async () => {
  plan({ statuses: [{ status_code: "IN_PROGRESS", video_status: { uploading_phase: { status: "in_progress", bytes_transferred: 50_000 } } }, { status_code: "FINISHED" }] });
  await adapter().publish(input({ remoteRef: "C1" }));
  const [up] = find("POST", "/ig-api-upload/");
  assert.equal(up.headers.offset, "50000");
  assert.equal(up.headers.file_size, String(videoSize), "file_size stays the whole file (to confirm in the real test)");
  assert.equal(up.body.length, videoSize - 50_000);
  assert.equal(containers().length, 0, "same container");
});

test("retry with a container that has a finished upload but still processes only waits", async () => {
  plan({ statuses: [{ status_code: "IN_PROGRESS", video_status: { uploading_phase: { status: "complete" } } }, { status_code: "FINISHED" }] });
  await adapter().publish(input({ remoteRef: "C1" }));
  assert.equal(find("POST", "/ig-api-upload/").length, 0);
});

test("a dead container (expired or error) is dropped and a new one is made", async () => {
  // The first status call answers about the old container (C1), then the new container has the same id in this fake.
  plan({ statuses: [{ status_code: "EXPIRED" }, { status_code: "FINISHED" }] });
  const refs: (string | null)[] = [];
  await adapter().publish(input({ remoteRef: "C1", onRemoteRef: (r) => void refs.push(r) }));
  assert.deepEqual(refs, [null, "C1"], "cleared, then the new container saved");
  assert.equal(containers().length, 1);
  assert.equal(find("POST", "/ig-api-upload/").length, 1);
});

test("a container that is already PUBLISHED is never published twice", async () => {
  plan({ statuses: [{ status_code: "PUBLISHED" }] });
  await assert.rejects(adapter().publish(input({ remoteRef: "C1" })), (e: { code?: string; retryable?: boolean }) => e.code === "already_published" && !e.retryable);
  assert.equal(find("POST", "/v27.0/IG1/media_publish").length, 0);
});

test("rupload failures: retriable follows Instagram's own flag", async () => {
  plan({ uploadReply: { status: 400, json: { success: false, debug_info: { retriable: true, type: "ProcessingFailedError", message: "Try later" } } } });
  await assert.rejects(adapter().publish(input()), (e: { code?: string; retryable?: boolean; message: string }) => e.code === "instagram_upload_failed" && e.retryable === true && /Try later/.test(e.message));

  plan({ uploadReply: { status: 400, json: { success: false, debug_info: { retriable: false, message: "Bad file" } } } });
  await assert.rejects(adapter().publish(input()), (e: { retryable?: boolean }) => e.retryable === false);
});

test("a dropped connection during the upload is retryable", async () => {
  plan();
  const original = route;
  route = (c) => (c.path.startsWith("/ig-api-upload/") ? { destroy: true } : original(c));
  await assert.rejects(adapter().publish(input()), (e: { code?: string; retryable?: boolean }) => e.code === "upload_interrupted" && e.retryable === true);
});

test("a dropped connection while publishing is NOT retried blindly", async () => {
  plan();
  const original = route;
  route = (c) => (c.path === "/v27.0/IG1/media_publish" ? { destroy: true } : original(c));
  await assert.rejects(adapter().publish(input()), (e: { code?: string; retryable?: boolean; message: string }) => e.code === "publish_unconfirmed" && !e.retryable && /Check the profile/.test(e.message));
});

test("if the permalink cannot be read the post still counts as published, with a generic link", async () => {
  plan({ permalinkReply: { status: 400, json: { error: { message: "(#100) Tried accessing nonexisting field (permalink)", type: "OAuthException", code: 100 } } } });
  const result = await adapter().publish(input());
  assert.deepEqual(result, { externalId: "M1", url: "https://www.instagram.com/" });
});

test("a rejected token is reauth_required (not retryable); a missing token or account is explained", async () => {
  plan({ createReply: { status: 400, json: { error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } } } });
  await assert.rejects(adapter().publish(input()), (e: { code?: string; retryable?: boolean }) => e.code === "reauth_required" && !e.retryable);
  await assert.rejects(adapter().publish(input({ tokens: { accessToken: null, refreshToken: null, expiresAt: null, scopes: [] } })), (e: { code?: string }) => e.code === "reauth_required");
  await assert.rejects(adapter().publish(input({ accountExternalId: undefined })), (e: { code?: string }) => e.code === "no_account");
});

test("status: published when the media can be read, unknown otherwise", async () => {
  plan();
  assert.equal(await adapter().status({ accessToken: "t" } as never, "M1"), "published");
  assert.equal(await adapter().status({ accessToken: "t" } as never, "NOPE"), "unknown");
  assert.equal(await adapter().status({ accessToken: null } as never, "M1"), "unknown");
});

test("non-retriable rupload HTTP 400 (ProcessingFailedError) clears remoteRef and hints MEDIA_PUBLIC_URL for large files", async () => {
  plan({
    uploadReply: {
      status: 400,
      json: { success: false, debug_info: { retriable: false, type: "ProcessingFailedError", message: "Request processing failed" } },
    },
  });
  const refs: (string | null)[] = [];
  await assert.rejects(
    adapter(5, { ruploadMaxMb: 0.1 }).publish(input({ onRemoteRef: (r) => void refs.push(r) })),
    (e: { code?: string; retryable?: boolean; message: string }) =>
      e.code === "instagram_upload_failed" &&
      e.retryable === false &&
      /Request processing failed/.test(e.message) &&
      /MEDIA_PUBLIC_URL/.test(e.message),
  );
  assert.deepEqual(refs, ["C1", null], "dead container reference is cleared so Retry creates a new one");
});

test("video_url (auto mode above threshold): creates token in store, skips rupload, polls, publishes and revokes token", async () => {
  plan({ statuses: [{ status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }] });
  const store = memoryGrantStore();
  const mediaUrls = createMediaUrlProvider(store, "https://media.example.com");
  const refs: (string | null)[] = [];

  const result = await adapter(5, { mediaUrls, uploadMode: "auto", ruploadMaxMb: 0.1 }).publish(
    input({ videoMime: "video/mp4", onRemoteRef: (r) => void refs.push(r) }),
  );

  assert.deepEqual(result, { externalId: "M1", url: "https://www.instagram.com/reel/abc/" });
  assert.deepEqual(refs, ["C1"], "container id saved right after creation");
  assert.equal(find("POST", "/ig-api-upload/").length, 0, "rupload is never called");

  const create = form(containers()[0]);
  assert.equal(create.get("media_type"), "REELS");
  assert.equal(create.has("upload_type"), false, "video_url containers do not send upload_type=resumable");
  const videoUrl = create.get("video_url") ?? "";
  assert.match(videoUrl, /^https:\/\/media\.example\.com\/media\/[A-Za-z0-9_-]{43}$/);
  assert.equal(create.get("caption"), "Quick recipe #dinner");

  const token = videoUrl.split("/").pop()!;
  assert.equal(await store.consume(token), null, "temporary token is revoked once container reaches FINISHED");

  const statusPolls = find("GET", "/v27.0/C1?");
  assert.equal(statusPolls.length, 2, "polled until FINISHED");
  for (const poll of statusPolls) {
    const fields = new URL(poll.path, "http://local").searchParams.get("fields");
    assert.equal(fields, "id,status,status_code", "waitUntilFinished polling never requests video_status");
  }
});

test("video_url (url mode): fails clearly without mediaUrls; auto mode below threshold stays on rupload", async () => {
  plan();
  await assert.rejects(
    adapter(5, { uploadMode: "url" }).publish(input()),
    (e: { code?: string; message: string }) => e.code === "not_configured" && /MEDIA_PUBLIC_URL/.test(e.message),
  );
  assert.equal(calls.length, 0);

  const store = memoryGrantStore();
  const createdTokens: string[] = [];
  const baseProvider = createMediaUrlProvider(store, "https://media.example.com");
  const trackedProvider = {
    async create(g: Parameters<typeof baseProvider.create>[0]) {
      const res = await baseProvider.create(g);
      createdTokens.push(res.token);
      return res;
    },
    revoke: (t: string) => baseProvider.revoke(t),
  };

  await adapter(5, { mediaUrls: trackedProvider, uploadMode: "auto", ruploadMaxMb: 15 }).publish(input());
  assert.equal(createdTokens.length, 0, "small file in auto mode uses rupload without creating a grant");
  assert.equal(find("POST", "/ig-api-upload/").length, 1);
});

test("default upload mode: uses video_url even for small videos when mediaUrls is configured, while auto/rupload remain explicit opt-ins", async () => {
  const store = memoryGrantStore();
  const createdTokens: string[] = [];
  const baseProvider = createMediaUrlProvider(store, "https://media.example.com");
  const mediaUrls = {
    async create(g: Parameters<typeof baseProvider.create>[0]) {
      const res = await baseProvider.create(g);
      createdTokens.push(res.token);
      return res;
    },
    revoke: (t: string) => baseProvider.revoke(t),
  };

  // Default (INSTAGRAM_UPLOAD_MODE unset) + mediaUrls configured: uses video_url even though video is ~200 KB (<= 15 MB).
  plan();
  await adapter(5, { mediaUrls }).publish(input());
  assert.equal(createdTokens.length, 1, "default mode with MEDIA_PUBLIC_URL uses video_url for small videos");
  assert.equal(find("POST", "/ig-api-upload/").length, 0, "rupload is not called by default when mediaUrls is available");
  assert.ok(form(containers()[0]).get("video_url")?.startsWith("https://media.example.com/media/"));

  // Explicit opt-in INSTAGRAM_UPLOAD_MODE=rupload forces rupload even with mediaUrls configured.
  calls.length = 0;
  process.env.INSTAGRAM_UPLOAD_MODE = "rupload";
  plan();
  await adapter(5, { mediaUrls }).publish(input());
  assert.equal(createdTokens.length, 1, "rupload opt-in does not create a media token");
  assert.equal(find("POST", "/ig-api-upload/").length, 1, "rupload opt-in uploads via rupload");

  // Explicit opt-in INSTAGRAM_UPLOAD_MODE=auto on a small file (<= 15 MB) uses rupload.
  calls.length = 0;
  process.env.INSTAGRAM_UPLOAD_MODE = "auto";
  plan();
  await adapter(5, { mediaUrls }).publish(input());
  assert.equal(createdTokens.length, 1, "auto opt-in on small file does not create a media token");
  assert.equal(find("POST", "/ig-api-upload/").length, 1, "auto opt-in on small file uses rupload");
});

test("video_url: POST /media failure and terminal ERROR status revoke the temporary token", async () => {
  const store = memoryGrantStore();
  const createdTokens: string[] = [];
  const baseProvider = createMediaUrlProvider(store, "https://media.example.com");
  const mediaUrls = {
    async create(g: Parameters<typeof baseProvider.create>[0]) {
      const res = await baseProvider.create(g);
      createdTokens.push(res.token);
      return res;
    },
    revoke: (t: string) => baseProvider.revoke(t),
  };

  plan({ createReply: { status: 400, json: { error: { message: "Bad video_url" } } } });
  await assert.rejects(
    adapter(5, { mediaUrls, uploadMode: "url" }).publish(input()),
    (e: { code?: string }) => e.code === "instagram_error",
  );
  assert.equal(createdTokens.length, 1);
  assert.equal(await store.consume(createdTokens[0]), null, "token revoked when POST /media fails");

  plan({ statuses: [{ status_code: "ERROR", status: "Error: download failed" }] });
  await assert.rejects(
    adapter(5, { mediaUrls, uploadMode: "url" }).publish(input()),
    (e: { code?: string; retryable?: boolean }) => e.code === "instagram_processing_failed" && !e.retryable,
  );
  assert.equal(createdTokens.length, 2);
  assert.equal(await store.consume(createdTokens[1]), null, "token revoked on terminal ERROR");
});

test("video_url: processing_timeout preserves token and remoteRef; retry resumes polling without rupload", async () => {
  const store = memoryGrantStore();
  const createdTokens: string[] = [];
  const baseProvider = createMediaUrlProvider(store, "https://media.example.com");
  const mediaUrls = {
    async create(g: Parameters<typeof baseProvider.create>[0]) {
      const res = await baseProvider.create(g);
      createdTokens.push(res.token);
      return res;
    },
    revoke: (t: string) => baseProvider.revoke(t),
  };

  plan({ statuses: [{ status_code: "IN_PROGRESS" }] });
  const refs: (string | null)[] = [];
  await assert.rejects(
    adapter(2, { mediaUrls, uploadMode: "url" }).publish(input({ onRemoteRef: (r) => void refs.push(r) })),
    (e: { code?: string; retryable?: boolean }) => e.code === "processing_timeout" && e.retryable === true,
  );
  assert.deepEqual(refs, ["C1"], "remoteRef is kept for retry");
  assert.equal(createdTokens.length, 1);
  assert.ok(await store.consume(createdTokens[0]), "token stays active because Meta may still be downloading");

  // Retry with the saved remoteRef: Meta reports IN_PROGRESS without uploading_phase -> poll directly, never call rupload.
  calls.length = 0;
  plan({ statuses: [{ status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }] });
  const result = await adapter(5, { mediaUrls, uploadMode: "url" }).publish(input({ remoteRef: "C1" }));
  assert.deepEqual(result, { externalId: "M1", url: "https://www.instagram.com/reel/abc/" });
  assert.equal(containers().length, 0, "reused existing container");
  assert.equal(find("POST", "/ig-api-upload/").length, 0, "did not attempt rupload on a video_url container");
  assert.equal(createdTokens.length, 1, "did not create a second token");
});

test("video_url: remoteRef resume falls back when Meta rejects video_status (code 100, subcode 2207065)", async () => {
  const store = memoryGrantStore();
  const mediaUrls = createMediaUrlProvider(store, "https://media.example.com");
  const statuses = [{ status_code: "IN_PROGRESS" }, { status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }];

  plan();
  const baseRoute = route;
  route = (c) => {
    if (c.method === "GET" && c.path.startsWith("/v27.0/C1?")) {
      const fields = new URL(c.path, "http://local").searchParams.get("fields") ?? "";
      if (fields.includes("video_status")) {
        return {
          status: 400,
          json: {
            error: {
              message: "O parâmetro video_status não é válido para o tipo de mídia",
              type: "OAuthException",
              code: 100,
              error_subcode: 2207065,
            },
          },
        };
      }
      return { json: statuses.length > 1 ? statuses.shift() : statuses[0] };
    }
    return baseRoute(c);
  };

  const result = await adapter(5, { mediaUrls, uploadMode: "url" }).publish(input({ remoteRef: "C1" }));
  assert.deepEqual(result, { externalId: "M1", url: "https://www.instagram.com/reel/abc/" });
  assert.equal(containers().length, 0, "reused existing container");
  assert.equal(find("POST", "/ig-api-upload/").length, 0, "did not attempt rupload after 2207065 fallback");

  const queriedFields = find("GET", "/v27.0/C1?").map((c) => new URL(c.path, "http://local").searchParams.get("fields"));
  assert.deepEqual(queriedFields, [
    "id,status,status_code,video_status",
    "id,status,status_code",
    "id,status,status_code",
    "id,status,status_code",
  ]);
});
