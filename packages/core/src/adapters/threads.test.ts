// Threads API tested against a LOCAL fake HTTP server and in-memory grant store. Nothing here reaches Threads.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { memoryGrantStore } from "../media-token";
import { createMediaUrlProvider } from "./instagram";
import { getAdapter, NotImplementedError } from "./index";
import {
  createThreadsAdapter,
  threadsError,
  THREADS_MAX_VIDEO_BYTES,
  THREADS_REFRESH_BEFORE_EXPIRY_MS,
  THREADS_SCOPES,
} from "./threads";
import { PlatformError } from "./types";

interface RecordedCall {
  method: string;
  path: string;
  auth: string | undefined;
  body: string;
}

let server: Server;
let base: string;
let dir: string;
let videoMp4: string;
let videoAvi: string;
let hugeMp4: string;
const calls: RecordedCall[] = [];
let handler: (req: RecordedCall) => { status?: number; json: unknown } = () => ({ json: {} });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "fanout-threads-"));
  videoMp4 = join(dir, "clip.mp4");
  videoAvi = join(dir, "clip.avi");
  hugeMp4 = join(dir, "huge.mp4");
  await writeFile(videoMp4, Buffer.from("fake-mp4-bytes"));
  await writeFile(videoAvi, Buffer.from("fake-avi-bytes"));
  await writeFile(hugeMp4, Buffer.alloc(0));
  await truncate(hugeMp4, THREADS_MAX_VIDEO_BYTES + 1);

  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rec: RecordedCall = {
      method: req.method ?? "",
      path: req.url ?? "",
      auth: req.headers.authorization,
      body: Buffer.concat(chunks).toString("utf8"),
    };
    calls.push(rec);
    const out = handler(rec);
    res.writeHead(out.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.json));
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
  process.env.THREADS_APP_ID = "th-app-id";
  process.env.THREADS_APP_SECRET = "th-app-secret";
  process.env.THREADS_REDIRECT_URI = "https://fanout.example.com/api/oauth/threads/callback";
});

const noSleep = async () => undefined;

function makeAdapter(opts: { withMedia?: boolean; maxPolls?: number; store?: ReturnType<typeof memoryGrantStore> } = {}) {
  const store = opts.store ?? memoryGrantStore();
  const mediaUrls = opts.withMedia === false ? undefined : createMediaUrlProvider(store, "https://media.example.com");
  const adapter = createThreadsAdapter(
    { auth: `${base}/oauth/authorize`, graph: base },
    { pollIntervalMs: 1, maxPolls: opts.maxPolls ?? 5, sleep: noSleep, mediaUrls },
  );
  return { adapter, store };
}

test("getAuthUrl carries Threads App ID, redirect_uri, scopes and state, without secret", () => {
  const { adapter } = makeAdapter();
  const url = new URL(adapter.getAuthUrl("csrf-state-1"));
  assert.equal(url.pathname, "/oauth/authorize");
  assert.equal(url.searchParams.get("client_id"), "th-app-id");
  assert.equal(url.searchParams.get("redirect_uri"), "https://fanout.example.com/api/oauth/threads/callback");
  assert.equal(url.searchParams.get("scope"), THREADS_SCOPES.join(","));
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), "csrf-state-1");
  assert.equal(url.searchParams.has("client_secret"), false);
  assert.equal(adapter.refreshBeforeExpiryMs, THREADS_REFRESH_BEFORE_EXPIRY_MS);
});

test("getAuthUrl falls back to APP_URL and throws clear error on missing credentials", () => {
  const { adapter } = makeAdapter();
  delete process.env.THREADS_REDIRECT_URI;
  process.env.APP_URL = "https://app.example.com/";
  assert.equal(
    new URL(adapter.getAuthUrl("s1")).searchParams.get("redirect_uri"),
    "https://app.example.com/api/oauth/threads/callback",
  );
  delete process.env.THREADS_APP_ID;
  assert.throws(() => adapter.getAuthUrl("s1"), /THREADS_APP_ID/);
  process.env.THREADS_APP_ID = "id";
  delete process.env.THREADS_APP_SECRET;
  assert.throws(() => adapter.getAuthUrl("s1"), /THREADS_APP_SECRET/);
});

test("connect exchanges code -> short token -> 60d long token -> /v1.0/me", async () => {
  handler = (req) => {
    if (req.method === "POST" && req.path === "/oauth/access_token") {
      return { json: { access_token: "short-tok", user_id: "9001" } };
    }
    if (req.method === "GET" && req.path.startsWith("/access_token?")) {
      return { json: { access_token: "long-tok-60d", token_type: "bearer", expires_in: 5184000 } };
    }
    if (req.method === "GET" && req.path.startsWith("/v1.0/me?")) {
      return { json: { id: "9001", username: "creator_handle", name: "Creator Name" } };
    }
    return { status: 404, json: {} };
  };

  const { adapter } = makeAdapter();
  const acc = await adapter.connect("auth-code-123");

  assert.equal(acc.accessToken, "long-tok-60d");
  assert.equal(acc.refreshToken, "long-tok-60d");
  assert.equal(acc.externalId, "9001");
  assert.equal(acc.displayName, "creator_handle");
  assert.deepEqual(acc.scopes, THREADS_SCOPES);
  const days = ((acc.expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
  assert.ok(days > 59 && days < 61, `expected ~60 days, got ${days}`);

  assert.equal(calls.length, 3);
  const shortBody = new URLSearchParams(calls[0]!.body);
  assert.equal(shortBody.get("client_id"), "th-app-id");
  assert.equal(shortBody.get("client_secret"), "th-app-secret");
  assert.equal(shortBody.get("grant_type"), "authorization_code");
  assert.equal(shortBody.get("code"), "auth-code-123");

  const longUrl = new URL(calls[1]!.path, base);
  assert.equal(longUrl.searchParams.get("grant_type"), "th_exchange_token");
  assert.equal(longUrl.searchParams.get("client_secret"), "th-app-secret");
  assert.equal(longUrl.searchParams.get("access_token"), "short-tok");

  const meUrl = new URL(calls[2]!.path, base);
  assert.equal(meUrl.pathname, "/v1.0/me");
  assert.equal(meUrl.searchParams.get("fields"), "id,username,name");
  assert.equal(calls[2]!.auth, "Bearer long-tok-60d");
});

test("refresh exchanges long-lived token via th_refresh_token and returns refreshToken equal to accessToken", async () => {
  handler = (req) => {
    if (req.method === "GET" && req.path.startsWith("/refresh_access_token?")) {
      return { json: { access_token: "renewed-tok", token_type: "bearer", expires_in: 5184000 } };
    }
    return { status: 404, json: {} };
  };

  const { adapter } = makeAdapter();
  const refreshed = await adapter.refresh!("old-long-tok");

  assert.equal(refreshed.accessToken, "renewed-tok");
  assert.equal(refreshed.refreshToken, "renewed-tok");
  const days = ((refreshed.expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
  assert.ok(days > 59 && days < 61);

  const reqUrl = new URL(calls[0]!.path, base);
  assert.equal(reqUrl.pathname, "/refresh_access_token");
  assert.equal(reqUrl.searchParams.get("grant_type"), "th_refresh_token");
  assert.equal(reqUrl.searchParams.get("access_token"), "old-long-tok");
});

test("publish full video flow: creates grant, polls until FINISHED, publishes, revokes token and fetches permalink", async () => {
  let polls = 0;
  let capturedVideoUrl = "";
  const refs: (string | null)[] = [];
  const store = memoryGrantStore();
  const { adapter } = makeAdapter({ store });

  handler = (req) => {
    if (req.method === "POST" && req.path === "/v1.0/9001/threads") {
      const form = new URLSearchParams(req.body);
      capturedVideoUrl = form.get("video_url") ?? "";
      assert.equal(form.get("media_type"), "VIDEO");
      assert.equal(form.get("text"), "Quick video #tips");
      return { json: { id: "container-1" } };
    }
    if (req.method === "GET" && req.path.startsWith("/v1.0/container-1?")) {
      polls++;
      return { json: { id: "container-1", status: polls < 2 ? "IN_PROGRESS" : "FINISHED" } };
    }
    if (req.method === "POST" && req.path === "/v1.0/9001/threads_publish") {
      const form = new URLSearchParams(req.body);
      assert.equal(form.get("creation_id"), "container-1");
      return { json: { id: "media-777" } };
    }
    if (req.method === "GET" && req.path.startsWith("/v1.0/media-777?")) {
      return { json: { id: "media-777", permalink: "https://www.threads.net/@creator/post/ABC123" } };
    }
    return { status: 404, json: {} };
  };

  const result = await adapter.publish({
    tokens: { accessToken: "tok", refreshToken: "tok", expiresAt: null, scopes: THREADS_SCOPES },
    accountExternalId: "9001",
    videoPath: videoMp4,
    videoMime: "video/mp4",
    fields: { caption: "Quick video #tips" },
    onRemoteRef: (ref) => void refs.push(ref),
  });

  assert.deepEqual(result, { externalId: "media-777", url: "https://www.threads.net/@creator/post/ABC123" });
  assert.deepEqual(refs, ["container-1"]);
  assert.match(capturedVideoUrl, /^https:\/\/media\.example\.com\/media\/[A-Za-z0-9_-]+$/);
  const token = capturedVideoUrl.split("/media/")[1]!;
  assert.equal(await store.consume(token), null, "temporary media token must be revoked after publish");
});

test("publish resumes from remoteRef when container is FINISHED, IN_PROGRESS, PUBLISHED or ERROR", async () => {
  const baseInput = {
    tokens: { accessToken: "tok", refreshToken: "tok", expiresAt: null, scopes: THREADS_SCOPES },
    accountExternalId: "9001",
    videoPath: videoMp4,
    videoMime: "video/mp4",
    fields: { caption: "Resume test" },
  };

  // 1) FINISHED -> goes directly to threads_publish (no new container, no extra polling)
  {
    calls.length = 0;
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-fin?")) return { json: { status: "FINISHED" } };
      if (req.method === "POST" && req.path === "/v1.0/9001/threads_publish") return { json: { id: "m-fin" } };
      if (req.method === "GET" && req.path.startsWith("/v1.0/m-fin?")) return { status: 500, json: {} };
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({ ...baseInput, remoteRef: "c-fin" });
    assert.deepEqual(res, { externalId: "m-fin", url: "https://www.threads.net/" });
    assert.equal(calls.filter((c) => c.path === "/v1.0/9001/threads").length, 0);
  }

  // 2) IN_PROGRESS -> skips creation, polls until FINISHED, then publishes
  {
    calls.length = 0;
    let statusCalls = 0;
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-prog?")) {
        statusCalls++;
        return { json: { status: statusCalls === 1 ? "IN_PROGRESS" : "FINISHED" } };
      }
      if (req.method === "POST" && req.path === "/v1.0/9001/threads_publish") return { json: { id: "m-prog" } };
      if (req.method === "GET" && req.path.startsWith("/v1.0/m-prog?")) {
        return { json: { permalink: "https://www.threads.net/@u/post/PROG" } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({ ...baseInput, remoteRef: "c-prog" });
    assert.equal(res.externalId, "m-prog");
    assert.equal(calls.filter((c) => c.path === "/v1.0/9001/threads").length, 0);
  }

  // 3) PUBLISHED -> throws already_published without re-publishing
  {
    calls.length = 0;
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-pub?")) return { json: { status: "PUBLISHED" } };
      return { status: 404, json: {} };
    };
    await assert.rejects(
      () => adapter.publish({ ...baseInput, remoteRef: "c-pub" }),
      (e: unknown) => e instanceof PlatformError && e.code === "already_published" && !e.retryable,
    );
  }

  // 4) ERROR -> clears remoteRef and creates a fresh container
  {
    calls.length = 0;
    const refs: (string | null)[] = [];
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-dead?")) return { json: { status: "ERROR", error_message: "FAILED" } };
      if (req.method === "POST" && req.path === "/v1.0/9001/threads") return { json: { id: "c-fresh" } };
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-fresh?")) return { json: { status: "FINISHED" } };
      if (req.method === "POST" && req.path === "/v1.0/9001/threads_publish") return { json: { id: "m-fresh" } };
      if (req.method === "GET" && req.path.startsWith("/v1.0/m-fresh?")) return { json: { permalink: "https://www.threads.net/@u/post/NEW" } };
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({ ...baseInput, remoteRef: "c-dead", onRemoteRef: (r) => void refs.push(r) });
    assert.equal(res.externalId, "m-fresh");
    assert.deepEqual(refs, [null, "c-fresh"]);
  }
});

test("processing_timeout is retryable and preserves the temporary media token; ERROR revokes it", async () => {
  const baseInput = {
    tokens: { accessToken: "tok", refreshToken: "tok", expiresAt: null, scopes: THREADS_SCOPES },
    accountExternalId: "9001",
    videoPath: videoMp4,
    videoMime: "video/mp4",
    fields: { caption: "Slow processing" },
  };

  // Timeout preserves token
  {
    const store = memoryGrantStore();
    let token = "";
    const { adapter } = makeAdapter({ store, maxPolls: 2 });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/v1.0/9001/threads") {
        const videoUrl = new URLSearchParams(req.body).get("video_url") ?? "";
        token = videoUrl.split("/media/")[1]!;
        return { json: { id: "c-slow" } };
      }
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-slow?")) {
        return { json: { status: "IN_PROGRESS" } };
      }
      return { status: 404, json: {} };
    };

    await assert.rejects(
      () => adapter.publish(baseInput),
      (e: unknown) => e instanceof PlatformError && e.code === "processing_timeout" && e.retryable === true,
    );
    assert.ok(await store.consume(token), "media token must be preserved on retryable processing_timeout");
  }

  // ERROR revokes token
  {
    const store = memoryGrantStore();
    let token = "";
    const { adapter } = makeAdapter({ store, maxPolls: 2 });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/v1.0/9001/threads") {
        const videoUrl = new URLSearchParams(req.body).get("video_url") ?? "";
        token = videoUrl.split("/media/")[1]!;
        return { json: { id: "c-err" } };
      }
      if (req.method === "GET" && req.path.startsWith("/v1.0/c-err?")) {
        return { json: { status: "ERROR", error_message: "FAILED_DOWNLOADING_VIDEO" } };
      }
      return { status: 404, json: {} };
    };

    await assert.rejects(
      () => adapter.publish(baseInput),
      (e: unknown) => e instanceof PlatformError && e.code === "threads_processing_failed" && !e.retryable,
    );
    assert.equal(await store.consume(token), null, "media token must be revoked on terminal ERROR");
  }
});

test("error classification: code 100 OAuthException is threads_error (sanitized), code 190 / 401 is reauth_required", () => {
  const paramErr = threadsError(400, {
    error: {
      type: "OAuthException",
      code: 100,
      error_subcode: 4279009,
      error_user_msg: "Cannot download https://media.example.com/media/abcDEF0123456789_-xyz?access_token=secret123",
      message: "Invalid parameter client_secret=topsecret",
    },
  });
  assert.equal(paramErr.code, "threads_error");
  assert.equal(paramErr.retryable, false);
  assert.match(paramErr.message, /code 100, subcode 4279009/);
  assert.match(paramErr.message, /\/media\/<redacted>/);
  assert.doesNotMatch(paramErr.message, /secret123/);
  assert.doesNotMatch(paramErr.message, /topsecret/);

  const expiredErr = threadsError(400, {
    error: { type: "OAuthException", code: 190, error_subcode: 463, message: "Session has expired" },
  });
  assert.equal(expiredErr.code, "reauth_required");

  const unauthErr = threadsError(401, { error: { message: "Unauthorized" } });
  assert.equal(unauthErr.code, "reauth_required");

  const rateErr = threadsError(429, { error: { message: "Too many requests" } });
  assert.equal(rateErr.code, "threads_unavailable");
  assert.equal(rateErr.retryable, true);
});

test("publish rejects missing mediaUrls, unsupported extension and files > 1 GB", async () => {
  const tokens = { accessToken: "tok", refreshToken: "tok", expiresAt: null, scopes: THREADS_SCOPES };

  const { adapter: noMedia } = makeAdapter({ withMedia: false });
  await assert.rejects(
    () => noMedia.publish({ tokens, accountExternalId: "9001", videoPath: videoMp4, fields: { caption: "hi" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "not_configured",
  );

  const { adapter } = makeAdapter();
  await assert.rejects(
    () => adapter.publish({ tokens, accountExternalId: "9001", videoPath: videoAvi, fields: { caption: "hi" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "video_invalid",
  );

  await assert.rejects(
    () => adapter.publish({ tokens, accountExternalId: "9001", videoPath: hugeMp4, fields: { caption: "hi" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "video_invalid" && /1 GB/.test(e.message),
  );
});

test("registry exposes Threads adapter and clean Facebook stub", () => {
  assert.equal(getAdapter("THREADS").platform, "THREADS");
  const fb = getAdapter("FACEBOOK");
  assert.equal(fb.platform, "FACEBOOK");
  assert.throws(() => fb.getAuthUrl("s"), NotImplementedError);
});
