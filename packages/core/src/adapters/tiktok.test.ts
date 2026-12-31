// TikTok OAuth v2 & Content Posting API v2 tested against a LOCAL fake HTTP server. Nothing here reaches TikTok.
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createTikTokAdapter,
  DEFAULT_CHUNK_BYTES,
  MAX_CHUNK_BYTES,
  MAX_CHUNKS,
  MAX_FINAL_CHUNK_BYTES,
  MIN_CHUNK_BYTES,
  planTikTokChunks,
  TIKTOK_SCOPES,
  tiktokError,
} from "./tiktok";
import { PlatformError, type TokenSet } from "./types";

const MB = 1024 * 1024;
const noSleep = async () => undefined;

interface RecordedCall {
  method: string;
  path: string;
  contentType: string | undefined;
  contentRange: string | undefined;
  auth: string | undefined;
  rawBody: Buffer;
  body: string;
}

let server: Server;
let base: string;
let tempDir: string;
const calls: RecordedCall[] = [];
let behavior: (call: RecordedCall) => { status?: number; json?: unknown; text?: string } = () => ({ json: {} });

before(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "fanout-tiktok-"));
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      const record: RecordedCall = {
        method: req.method ?? "",
        path: req.url ?? "",
        contentType: req.headers["content-type"],
        contentRange: req.headers["content-range"],
        auth: req.headers.authorization,
        rawBody,
        body: req.method === "PUT" ? "" : rawBody.toString("utf8"),
      };
      calls.push(record);
      const out = behavior(record);
      if (out.text !== undefined) {
        res.writeHead(out.status ?? 200, { "content-type": "text/plain" });
        res.end(out.text);
      } else {
        res.writeHead(out.status ?? 200, { "content-type": "application/json" });
        res.end(JSON.stringify(out.json ?? {}));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  await rm(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  process.env.TIKTOK_CLIENT_KEY = "tt-client-key";
  process.env.TIKTOK_CLIENT_SECRET = "tt-client-secret";
  process.env.TIKTOK_REDIRECT_URI = "https://fanout.example.com/api/oauth/tiktok/callback";
  delete process.env.TIKTOK_PUBLISH_MODE;
});

const adapter = (opts = {}) =>
  createTikTokAdapter({ auth: `${base}/v2/auth/authorize/`, api: base }, { sleep: noSleep, pollIntervalMs: 1, ...opts });

const tokens = (accessToken = "acc-live"): TokenSet => ({
  accessToken,
  refreshToken: "ref-1",
  expiresAt: new Date(Date.now() + 3600_000),
  scopes: TIKTOK_SCOPES,
});

// ---------- OAuth v2 ----------

test("getAuthUrl uses client_key, comma-separated scopes and state, without leaking client_secret", () => {
  const url = new URL(adapter().getAuthUrl("state-abc"));
  assert.equal(url.pathname, "/v2/auth/authorize/");
  assert.equal(url.searchParams.get("client_key"), "tt-client-key");
  assert.equal(url.searchParams.has("client_id"), false);
  assert.equal(url.searchParams.has("client_secret"), false);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("scope"), TIKTOK_SCOPES.join(","));
  assert.equal(url.searchParams.get("redirect_uri"), "https://fanout.example.com/api/oauth/tiktok/callback");
  assert.equal(url.searchParams.get("state"), "state-abc");
});

test("getAuthUrl falls back to APP_URL and throws clear errors when credentials are missing", () => {
  delete process.env.TIKTOK_REDIRECT_URI;
  process.env.APP_URL = "https://demo.example.com/";
  assert.equal(
    new URL(adapter().getAuthUrl("s1")).searchParams.get("redirect_uri"),
    "https://demo.example.com/api/oauth/tiktok/callback",
  );

  delete process.env.TIKTOK_CLIENT_KEY;
  assert.throws(() => adapter().getAuthUrl("s1"), /TIKTOK_CLIENT_KEY/);
  process.env.TIKTOK_CLIENT_KEY = "k";
  delete process.env.TIKTOK_CLIENT_SECRET;
  assert.throws(() => adapter().getAuthUrl("s1"), /TIKTOK_CLIENT_SECRET/);
});

test("connect exchanges authorization code and fetches user/info displayName", async () => {
  behavior = (c) => {
    if (c.path === "/v2/oauth/token/") {
      return {
        json: {
          access_token: "acc-1",
          refresh_token: "ref-1",
          expires_in: 86400,
          refresh_expires_in: 31536000,
          open_id: "open-123",
          scope: "user.info.basic,video.publish,video.upload",
          token_type: "Bearer",
        },
      };
    }
    if (c.path.startsWith("/v2/user/info/")) {
      return {
        json: {
          data: {
            user: {
              open_id: "open-123",
              display_name: "Creator Name",
              username: "creator_handle",
              avatar_url: "https://cdn.example.com/avatar.png",
            },
          },
          error: { code: "ok", message: "", log_id: "log1" },
        },
      };
    }
    return { status: 404, json: {} };
  };

  const acc = await adapter().connect("auth-code-99");
  assert.equal(acc.externalId, "open-123");
  assert.equal(acc.displayName, "creator_handle");
  assert.equal(acc.accessToken, "acc-1");
  assert.equal(acc.refreshToken, "ref-1");
  assert.ok(acc.expiresAt instanceof Date);
  assert.deepEqual(acc.scopes, TIKTOK_SCOPES);

  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.path, "/v2/oauth/token/");
  assert.match(calls[0]!.contentType ?? "", /application\/x-www-form-urlencoded/);
  const form = new URLSearchParams(calls[0]!.body);
  assert.equal(form.get("client_key"), "tt-client-key");
  assert.equal(form.get("client_secret"), "tt-client-secret");
  assert.equal(form.get("code"), "auth-code-99");
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("redirect_uri"), "https://fanout.example.com/api/oauth/tiktok/callback");

  assert.equal(calls[1]!.method, "GET");
  assert.equal(calls[1]!.auth, "Bearer acc-1");
  assert.match(calls[1]!.path, /\/v2\/user\/info\/\?fields=open_id,display_name,username,avatar_url/);
});

test("connect falls back to display_name and then open_id when user/info is partial or fails", async () => {
  behavior = (c) => {
    if (c.path === "/v2/oauth/token/") {
      return { json: { access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600, open_id: "open-456" } };
    }
    return { status: 500, json: { error: { code: "internal_error", message: "boom" } } };
  };

  const accFallback = await adapter().connect("code-2");
  assert.equal(accFallback.externalId, "open-456");
  assert.equal(accFallback.displayName, "open-456");

  behavior = (c) => {
    if (c.path === "/v2/oauth/token/") {
      return { json: { access_token: "acc-3", refresh_token: "ref-3", expires_in: 3600, open_id: "open-789" } };
    }
    return {
      json: {
        data: { user: { open_id: "open-789", display_name: "Only Display Name" } },
        error: { code: "ok", message: "" },
      },
    };
  };

  const accDisplay = await adapter().connect("code-3");
  assert.equal(accDisplay.displayName, "Only Display Name");
});

test("refresh returns new accessToken and rotated refreshToken", async () => {
  behavior = () => ({
    json: {
      access_token: "acc-new",
      refresh_token: "ref-rotated",
      expires_in: 86400,
      refresh_expires_in: 31536000,
      scope: "user.info.basic,video.publish",
    },
  });

  const next = await adapter().refresh("ref-old");
  assert.equal(next.accessToken, "acc-new");
  assert.equal(next.refreshToken, "ref-rotated");
  assert.ok(next.expiresAt instanceof Date);
  assert.ok(next.refreshExpiresAt instanceof Date);
  assert.deepEqual(next.scopes, ["user.info.basic", "video.publish"]);

  assert.equal(calls.length, 1);
  const form = new URLSearchParams(calls[0]!.body);
  assert.equal(form.get("client_key"), "tt-client-key");
  assert.equal(form.get("client_secret"), "tt-client-secret");
  assert.equal(form.get("grant_type"), "refresh_token");
  assert.equal(form.get("refresh_token"), "ref-old");
});

test("refresh throws reauth_required on revoked/invalid token and retryable error on 500 or 429", async () => {
  behavior = () => ({
    status: 400,
    json: { error: "invalid_grant", error_description: "Refresh token is expired or revoked." },
  });
  await assert.rejects(
    () => adapter().refresh("ref-dead"),
    (e: unknown) => e instanceof PlatformError && e.code === "reauth_required" && e.retryable === false,
  );

  behavior = () => ({ status: 500, json: { error: { code: "internal_error", message: "Upstream error" } } });
  await assert.rejects(
    () => adapter().refresh("ref-1"),
    (e: unknown) => e instanceof PlatformError && e.retryable === true,
  );

  behavior = () => ({ status: 429, json: { error: { code: "rate_limit_exceeded", message: "Slow down" } } });
  await assert.rejects(
    () => adapter().refresh("ref-1"),
    (e: unknown) => e instanceof PlatformError && e.retryable === true,
  );
});

test("revoke sends client_key, client_secret and token to /v2/oauth/revoke/", async () => {
  behavior = () => ({ status: 200, json: {} });

  await adapter().revoke("tok-to-revoke");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.path, "/v2/oauth/revoke/");
  const form = new URLSearchParams(calls[0]!.body);
  assert.equal(form.get("client_key"), "tt-client-key");
  assert.equal(form.get("client_secret"), "tt-client-secret");
  assert.equal(form.get("token"), "tok-to-revoke");
});

// ---------- planTikTokChunks ----------

function assertChunkInvariants(plan: ReturnType<typeof planTikTokChunks>) {
  assert.equal(plan.ranges.length, plan.totalChunkCount);
  assert.equal(plan.ranges[0]!.start, 0);
  assert.equal(plan.ranges[plan.ranges.length - 1]!.end, plan.videoSize - 1);
  let covered = 0;
  for (let i = 0; i < plan.ranges.length; i++) {
    const r = plan.ranges[i]!;
    assert.equal(r.start, covered);
    assert.equal(r.size, r.end - r.start + 1);
    covered += r.size;
  }
  assert.equal(covered, plan.videoSize);

  if (plan.totalChunkCount === 1) {
    assert.equal(plan.chunkSize, plan.videoSize);
    assert.ok(plan.videoSize <= MAX_CHUNK_BYTES);
  } else {
    assert.ok(plan.totalChunkCount >= 2 && plan.totalChunkCount <= MAX_CHUNKS);
    assert.ok(plan.chunkSize >= MIN_CHUNK_BYTES && plan.chunkSize <= MAX_CHUNK_BYTES);
    assert.equal(plan.totalChunkCount, Math.floor(plan.videoSize / plan.chunkSize));
    assert.ok(plan.ranges[plan.ranges.length - 1]!.size <= MAX_FINAL_CHUNK_BYTES);
  }
}

test("planTikTokChunks: < 5 MB file uses 1 chunk equal to videoSize", () => {
  const plan = planTikTokChunks(2 * MB, DEFAULT_CHUNK_BYTES);
  assert.equal(plan.chunkSize, 2 * MB);
  assert.equal(plan.totalChunkCount, 1);
  assert.deepEqual(plan.ranges, [{ start: 0, end: 2 * MB - 1, size: 2 * MB }]);
  assertChunkInvariants(plan);
});

test("planTikTokChunks: production regression 14,944,589 bytes (~14.25 MB) uses 1 chunk with chunkSize === videoSize", () => {
  const prodSize = 14_944_589;
  const plan = planTikTokChunks(prodSize, DEFAULT_CHUNK_BYTES);
  assert.equal(plan.totalChunkCount, 1);
  assert.equal(plan.chunkSize, prodSize);
  assert.deepEqual(plan.ranges, [{ start: 0, end: prodSize - 1, size: prodSize }]);
  assertChunkInvariants(plan);
});

test("planTikTokChunks: exact boundaries around 10 MB, 20 MB, 64 MB, and > 64 MB", () => {
  // 10 MB + 1 with 10 MB preferred -> single chunk with chunkSize === videoSize
  const tenPlusOne = planTikTokChunks(10 * MB + 1, DEFAULT_CHUNK_BYTES);
  assert.equal(tenPlusOne.totalChunkCount, 1);
  assert.equal(tenPlusOne.chunkSize, 10 * MB + 1);
  assert.deepEqual(tenPlusOne.ranges, [{ start: 0, end: 10 * MB, size: 10 * MB + 1 }]);
  assertChunkInvariants(tenPlusOne);

  // 20 MB - 1 with 10 MB preferred -> single chunk with chunkSize === videoSize
  const twentyMinusOne = planTikTokChunks(20 * MB - 1, DEFAULT_CHUNK_BYTES);
  assert.equal(twentyMinusOne.totalChunkCount, 1);
  assert.equal(twentyMinusOne.chunkSize, 20 * MB - 1);
  assert.deepEqual(twentyMinusOne.ranges, [{ start: 0, end: 20 * MB - 2, size: 20 * MB - 1 }]);
  assertChunkInvariants(twentyMinusOne);

  // Exactly 20 MB with 10 MB preferred -> 2 chunks of 10 MB
  const exactTwenty = planTikTokChunks(20 * MB, DEFAULT_CHUNK_BYTES);
  assert.equal(exactTwenty.totalChunkCount, 2);
  assert.equal(exactTwenty.chunkSize, 10 * MB);
  assert.deepEqual(exactTwenty.ranges, [
    { start: 0, end: 10 * MB - 1, size: 10 * MB },
    { start: 10 * MB, end: 20 * MB - 1, size: 10 * MB },
  ]);
  assertChunkInvariants(exactTwenty);

  // Exactly 64 MB: single chunk when preferred = 64 MB; 6 chunks when preferred = 10 MB
  const sixtyFourSingle = planTikTokChunks(64 * MB, MAX_CHUNK_BYTES);
  assert.equal(sixtyFourSingle.totalChunkCount, 1);
  assert.equal(sixtyFourSingle.chunkSize, 64 * MB);
  assert.deepEqual(sixtyFourSingle.ranges, [{ start: 0, end: 64 * MB - 1, size: 64 * MB }]);
  assertChunkInvariants(sixtyFourSingle);

  const sixtyFourMulti = planTikTokChunks(64 * MB, DEFAULT_CHUNK_BYTES);
  assert.equal(sixtyFourMulti.totalChunkCount, 6);
  assert.equal(sixtyFourMulti.chunkSize, 10 * MB);
  assert.equal(sixtyFourMulti.ranges[5]!.size, 14 * MB);
  assertChunkInvariants(sixtyFourMulti);

  // 70 MB with preferred = 64 MB -> forced into 2 chunks of 35 MB (TikTok requires >= 2 chunks above 64 MB)
  const seventy = planTikTokChunks(70 * MB, MAX_CHUNK_BYTES);
  assert.equal(seventy.totalChunkCount, 2);
  assert.equal(seventy.chunkSize, 35 * MB);
  assert.deepEqual(seventy.ranges, [
    { start: 0, end: 35 * MB - 1, size: 35 * MB },
    { start: 35 * MB, end: 70 * MB - 1, size: 35 * MB },
  ]);
  assertChunkInvariants(seventy);
});

test("planTikTokChunks: 25 MB with 10 MB chunk yields 2 chunks (10 MB + 15 MB)", () => {
  const plan = planTikTokChunks(25 * MB, DEFAULT_CHUNK_BYTES);
  assert.equal(plan.chunkSize, 10 * MB);
  assert.equal(plan.totalChunkCount, 2);
  assert.deepEqual(plan.ranges, [
    { start: 0, end: 10 * MB - 1, size: 10 * MB },
    { start: 10 * MB, end: 25 * MB - 1, size: 15 * MB },
  ]);
  assertChunkInvariants(plan);
});

test("planTikTokChunks: large file adjusts chunkSize to stay <= 1000 chunks and final chunk <= 128 MB", () => {
  const twentyGb = 20 * 1024 * MB;
  const plan = planTikTokChunks(twentyGb, DEFAULT_CHUNK_BYTES);
  assertChunkInvariants(plan);

  // Oversized file beyond TikTok's maximum chunk capacity fails cleanly
  assert.throws(
    () => planTikTokChunks(1002 * 64 * MB),
    (e: unknown) => e instanceof PlatformError && e.code === "video_invalid",
  );
});

test("planTikTokChunks: 0 bytes throws video_invalid", () => {
  assert.throws(
    () => planTikTokChunks(0),
    (e: unknown) => e instanceof PlatformError && e.code === "video_invalid",
  );
});

// ---------- creatorInfo ----------

test("creatorInfo parses response fields and propagates reauth_required on 401", async () => {
  behavior = () => ({
    json: {
      data: {
        creator_avatar_url: "https://cdn.example.com/a.jpg",
        creator_username: "demo_user",
        creator_nickname: "Demo User",
        privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        comment_disabled: false,
        duet_disabled: true,
        stitch_disabled: false,
        max_video_post_duration_sec: 600,
      },
      error: { code: "ok", message: "" },
    },
  });

  const info = await adapter().creatorInfo("acc-live");
  assert.deepEqual(info, {
    creatorAvatarUrl: "https://cdn.example.com/a.jpg",
    creatorUsername: "demo_user",
    creatorNickname: "Demo User",
    privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
    commentDisabled: false,
    duetDisabled: true,
    stitchDisabled: false,
    maxVideoPostDurationSec: 600,
  });
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.path, "/v2/post/publish/creator_info/query/");
  assert.equal(calls[0]!.auth, "Bearer acc-live");
  assert.equal(calls[0]!.body, "{}");

  behavior = () => ({ status: 401, json: { error: { code: "access_token_invalid", message: "expired" } } });
  await assert.rejects(
    () => adapter().creatorInfo("acc-dead"),
    (e: unknown) => e instanceof PlatformError && e.code === "reauth_required",
  );
});

// ---------- publish & status ----------

test("publish Direct Post multi-chunk: init, PUT chunks without Authorization, remoteRef, polling and public ID", async () => {
  // 11 MB with 5 MB chunk -> 2 chunks: 5 MB + 6 MB (tests real TikTok chunking rules).
  const videoPath = path.join(tempDir, "multi.mp4");
  const totalBytes = 11 * MB;
  const payload = Buffer.alloc(totalBytes, 0x41);
  payload.fill(0x42, MIN_CHUNK_BYTES);
  await writeFile(videoPath, payload);

  const receivedChunks: Buffer[] = [];
  const savedRefs: (string | null)[] = [];
  const progresses: number[] = [];
  let pollCount = 0;

  behavior = (c) => {
    if (c.path === "/v2/post/publish/video/init/") {
      return {
        json: {
          data: { publish_id: "pub-123", upload_url: `${base}/upload/pub-123` },
          error: { code: "ok", message: "" },
        },
      };
    }
    if (c.method === "PUT" && c.path === "/upload/pub-123") {
      receivedChunks.push(c.rawBody);
      return { status: receivedChunks.length === 1 ? 206 : 201, text: "" };
    }
    if (c.path === "/v2/post/publish/status/fetch/") {
      pollCount++;
      if (pollCount === 1) {
        return { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok", message: "" } } };
      }
      return {
        json: {
          data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["73000000000001"] },
          error: { code: "ok", message: "" },
        },
      };
    }
    return { status: 404, json: {} };
  };

  const res = await adapter({ chunkBytes: MIN_CHUNK_BYTES }).publish({
    tokens: tokens(),
    videoPath,
    videoMime: "video/mp4",
    fields: {
      mode: "direct",
      caption: "Hello TikTok #test",
      privacyLevel: "SELF_ONLY",
      disableComment: false,
      disableDuet: true,
      disableStitch: true,
      brandOrganicToggle: true,
      brandContentToggle: false,
      creatorUsername: "demo_user",
    },
    onRemoteRef: (r) => void savedRefs.push(r),
    onProgress: (p) => void progresses.push(p),
  });

  assert.deepEqual(res, {
    externalId: "73000000000001",
    url: "https://www.tiktok.com/@demo_user/video/73000000000001",
  });
  assert.deepEqual(savedRefs, ["pub-123"]);
  assert.equal(progresses[progresses.length - 1], 100);

  // Verify init body
  const initBody = JSON.parse(calls[0]!.body);
  assert.equal(initBody.post_info.title, "Hello TikTok #test");
  assert.equal(initBody.post_info.privacy_level, "SELF_ONLY");
  assert.equal(initBody.post_info.disable_comment, false);
  assert.equal(initBody.post_info.disable_duet, true);
  assert.equal(initBody.post_info.disable_stitch, true);
  assert.equal(initBody.post_info.brand_organic_toggle, true);
  assert.equal(initBody.post_info.brand_content_toggle, false);
  assert.deepEqual(initBody.source_info, {
    source: "FILE_UPLOAD",
    video_size: totalBytes,
    chunk_size: MIN_CHUNK_BYTES,
    total_chunk_count: 2,
  });

  // Verify PUT chunks: exact Content-Range and NO Authorization header
  const puts = calls.filter((c) => c.method === "PUT");
  assert.equal(puts.length, 2);
  assert.equal(puts[0]!.auth, undefined, "PUT to presigned upload_url must never send Authorization");
  assert.equal(puts[1]!.auth, undefined);
  assert.equal(puts[0]!.contentType, "video/mp4");
  assert.equal(puts[0]!.contentRange, `bytes 0-${MIN_CHUNK_BYTES - 1}/${totalBytes}`);
  assert.equal(puts[1]!.contentRange, `bytes ${MIN_CHUNK_BYTES}-${totalBytes - 1}/${totalBytes}`);
  assert.equal(Buffer.concat(receivedChunks).equals(payload), true);
});

test("publish Inbox mode calls /inbox/video/init/ without post_info and finishes on SEND_TO_USER_INBOX", async () => {
  const videoPath = path.join(tempDir, "inbox.mov");
  await writeFile(videoPath, Buffer.alloc(1024, 0x33));

  behavior = (c) => {
    if (c.path === "/v2/post/publish/inbox/video/init/") {
      return {
        json: {
          data: { publish_id: "pub-inbox-1", upload_url: `${base}/upload/inbox-1` },
          error: { code: "ok", message: "" },
        },
      };
    }
    if (c.method === "PUT") return { status: 201, text: "" };
    if (c.path === "/v2/post/publish/status/fetch/") {
      return { json: { data: { status: "SEND_TO_USER_INBOX" }, error: { code: "ok", message: "" } } };
    }
    return { status: 404, json: {} };
  };

  const res = await adapter().publish({
    tokens: tokens(),
    videoPath,
    videoMime: "video/quicktime",
    fields: { mode: "inbox" },
  });

  assert.deepEqual(res, { externalId: "pub-inbox-1", url: "https://www.tiktok.com/" });
  const initBody = JSON.parse(calls[0]!.body);
  assert.equal("post_info" in initBody, false);
  assert.equal(calls[1]!.contentType, "video/quicktime");
  assert.equal(calls[1]!.auth, undefined);
});

test("publish resumes from existing remoteRef when PROCESSING_UPLOAD or already PUBLISH_COMPLETE", async () => {
  const videoPath = path.join(tempDir, "resume.mp4");
  await writeFile(videoPath, Buffer.alloc(512, 0x11));

  // Case 1: remoteRef is already PROCESSING_UPLOAD -> skips init & PUT, polls to PUBLISH_COMPLETE
  let fetches = 0;
  behavior = (c) => {
    if (c.path === "/v2/post/publish/status/fetch/") {
      fetches++;
      if (fetches === 1) return { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok", message: "" } } };
      return { json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: "998877" }, error: { code: "ok", message: "" } } };
    }
    return { status: 500, json: {} };
  };

  const r1 = await adapter().publish({
    tokens: tokens(),
    videoPath,
    remoteRef: "pub-existing-1",
    fields: { mode: "direct", privacyLevel: "SELF_ONLY" },
  });
  assert.deepEqual(r1, { externalId: "998877", url: "https://www.tiktok.com/" });
  assert.equal(calls.every((c) => c.path === "/v2/post/publish/status/fetch/"), true);

  // Case 2: remoteRef is already PUBLISH_COMPLETE (empty public ID in SELF_ONLY -> falls back to publishId)
  calls.length = 0;
  behavior = () => ({
    json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [] }, error: { code: "ok", message: "" } },
  });
  const r2 = await adapter().publish({
    tokens: tokens(),
    videoPath,
    remoteRef: "pub-done-2",
    fields: { mode: "direct", privacyLevel: "SELF_ONLY" },
  });
  assert.deepEqual(r2, { externalId: "pub-done-2", url: "https://www.tiktok.com/" });
  assert.equal(calls.length, 1);
});

test("publish refuses direct mode when privacyLevel is missing", async () => {
  const videoPath = path.join(tempDir, "noprivacy.mp4");
  await writeFile(videoPath, Buffer.alloc(512, 0x11));

  await assert.rejects(
    () => adapter().publish({ tokens: tokens(), videoPath, fields: { mode: "direct", caption: "Hi" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "tiktok_privacy_required" && e.retryable === false,
  );
  assert.equal(calls.length, 0);
});

test("publish maps unaudited_client, spam_risk_too_many_pending_share, FAILED fail_reason and processing_timeout", async () => {
  const videoPath = path.join(tempDir, "errors.mp4");
  await writeFile(videoPath, Buffer.alloc(512, 0x22));

  // unaudited_client_can_only_post_to_private_accounts
  behavior = () => ({
    status: 403,
    json: { error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "Audit required" } },
  });
  await assert.rejects(
    () => adapter().publish({ tokens: tokens(), videoPath, fields: { mode: "direct", privacyLevel: "PUBLIC_TO_EVERYONE" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "unaudited_client" && e.retryable === false && /SELF_ONLY/i.test(e.message),
  );

  // spam_risk_too_many_pending_share
  behavior = () => ({
    status: 403,
    json: { error: { code: "spam_risk_too_many_pending_share", message: "Too many pending" } },
  });
  await assert.rejects(
    () => adapter().publish({ tokens: tokens(), videoPath, fields: { mode: "inbox" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "tiktok_inbox_limit" && e.retryable === false && /5/.test(e.message),
  );

  // FAILED with fail_reason during polling
  behavior = (c) => {
    if (c.path.endsWith("/init/")) {
      return { json: { data: { publish_id: "pub-fail", upload_url: `${base}/upload/fail` }, error: { code: "ok", message: "" } } };
    }
    if (c.method === "PUT") return { status: 201, text: "" };
    return { json: { data: { status: "FAILED", fail_reason: "video_pull_failed" }, error: { code: "ok", message: "" } } };
  };
  await assert.rejects(
    () => adapter().publish({ tokens: tokens(), videoPath, fields: { mode: "direct", privacyLevel: "SELF_ONLY" } }),
    (e: unknown) =>
      e instanceof PlatformError && e.code === "tiktok_processing_failed" && e.retryable === false && /video_pull_failed/.test(e.message),
  );

  // processing_timeout (retryable, keeps remoteRef)
  const refs: (string | null)[] = [];
  behavior = (c) => {
    if (c.path.endsWith("/init/")) {
      return { json: { data: { publish_id: "pub-slow", upload_url: `${base}/upload/slow` }, error: { code: "ok", message: "" } } };
    }
    if (c.method === "PUT") return { status: 201, text: "" };
    return { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok", message: "" } } };
  };
  await assert.rejects(
    () =>
      adapter({ maxPolls: 2 }).publish({
        tokens: tokens(),
        videoPath,
        fields: { mode: "direct", privacyLevel: "SELF_ONLY" },
        onRemoteRef: (r) => void refs.push(r),
      }),
    (e: unknown) => e instanceof PlatformError && e.code === "processing_timeout" && e.retryable === true,
  );
  assert.deepEqual(refs, ["pub-slow"]);
});

test("status maps TikTok states and tiktokError handles both error formats", async () => {
  behavior = () => ({ json: { data: { status: "PUBLISH_COMPLETE" }, error: { code: "ok", message: "" } } });
  assert.equal(await adapter().status(tokens(), "pub-1"), "published");

  behavior = () => ({ json: { data: { status: "PROCESSING_DOWNLOAD" }, error: { code: "ok", message: "" } } });
  assert.equal(await adapter().status(tokens(), "pub-1"), "processing");

  behavior = () => ({ json: { data: { status: "FAILED" }, error: { code: "ok", message: "" } } });
  assert.equal(await adapter().status(tokens(), "pub-1"), "failed");

  const apiErr = tiktokError(401, { error: { code: "access_token_invalid", message: "bad token" } });
  assert.equal(apiErr.code, "reauth_required");
  assert.equal(apiErr.retryable, false);

  const oauthErr = tiktokError(400, { error: "invalid_client", error_description: "wrong secret" });
  assert.equal(oauthErr.code, "not_configured");
});
