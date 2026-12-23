// Facebook Page API tested against a LOCAL fake HTTP server and in-memory grant store. Nothing here reaches Meta.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { memoryGrantStore } from "../media-token";
import { createMediaUrlProvider } from "./instagram";
import { getAdapter } from "./index";
import {
  createFacebookAdapter,
  facebookError,
  facebookRuploadMaxMb,
  facebookUploadMode,
  FACEBOOK_SCOPES,
  type FacebookUploadMode,
} from "./facebook";
import { PlatformError } from "./types";

interface RecordedCall {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let server: Server;
let base: string;
let dir: string;
let videoMp4: string;
const calls: RecordedCall[] = [];
let handler: (req: RecordedCall) => { status?: number; json: unknown } = () => ({ json: {} });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "fanout-facebook-"));
  videoMp4 = join(dir, "sample.mp4");
  await writeFile(videoMp4, Buffer.from("fake-facebook-video-bytes"));

  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rec: RecordedCall = {
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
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
  process.env.META_APP_ID = "meta-app-id";
  process.env.META_APP_SECRET = "meta-app-secret";
  process.env.FACEBOOK_REDIRECT_URI = "https://fanout.example.com/api/oauth/facebook/callback";
  delete process.env.FACEBOOK_CONFIG_ID;
  delete process.env.FACEBOOK_API_VERSION;
  delete process.env.INSTAGRAM_API_VERSION;
  delete process.env.FACEBOOK_UPLOAD_MODE;
  delete process.env.FACEBOOK_RUPLOAD_MAX_MB;
  delete process.env.INSTAGRAM_RUPLOAD_MAX_MB;
});

const noSleep = async () => undefined;

function makeAdapter(opts: {
  withMedia?: boolean;
  uploadMode?: FacebookUploadMode;
  ruploadMaxMb?: number;
  maxPolls?: number;
  store?: ReturnType<typeof memoryGrantStore>;
} = {}) {
  const store = opts.store ?? memoryGrantStore();
  const mediaUrls = opts.withMedia === false ? undefined : createMediaUrlProvider(store, "https://media.example.com");
  const adapter = createFacebookAdapter(
    {
      auth: `${base}/dialog/oauth`,
      graph: `${base}/graph`,
      graphVideo: `${base}/graph-video`,
      rupload: `${base}/rupload`,
    },
    {
      pollIntervalMs: 1,
      maxPolls: opts.maxPolls ?? 4,
      sleep: noSleep,
      mediaUrls,
      uploadMode: opts.uploadMode,
      ruploadMaxMb: opts.ruploadMaxMb,
    },
  );
  return { adapter, store };
}

test("getAuthUrl uses scope by default and config_id when FACEBOOK_CONFIG_ID is set", () => {
  const { adapter } = makeAdapter();
  const urlWithScope = new URL(adapter.getAuthUrl("state-1"));
  assert.equal(urlWithScope.pathname, "/dialog/oauth");
  assert.equal(urlWithScope.searchParams.get("client_id"), "meta-app-id");
  assert.equal(urlWithScope.searchParams.get("scope"), FACEBOOK_SCOPES.join(","));
  assert.equal(urlWithScope.searchParams.has("config_id"), false);
  assert.equal(urlWithScope.searchParams.get("state"), "state-1");

  process.env.FACEBOOK_CONFIG_ID = "fb-cfg-99";
  const urlWithCfg = new URL(adapter.getAuthUrl("state-2"));
  assert.equal(urlWithCfg.searchParams.get("config_id"), "fb-cfg-99");
  assert.equal(urlWithCfg.searchParams.has("scope"), false);
});

test("connectAll exchanges short token -> long token -> /me/accounts with per-Page non-expiring tokens", async () => {
  handler = (req) => {
    if (req.path.startsWith("/graph/v27.0/oauth/access_token?") && req.path.includes("code=auth-code")) {
      return { json: { access_token: "short-user-tok", expires_in: 3600 } };
    }
    if (req.path.startsWith("/graph/v27.0/oauth/access_token?") && req.path.includes("grant_type=fb_exchange_token")) {
      return { json: { access_token: "long-user-tok", expires_in: 5184000 } };
    }
    if (req.path.startsWith("/graph/v27.0/me/accounts?")) {
      return {
        json: {
          data: [
            { id: "101", name: "Main Page", tasks: ["CREATE_CONTENT"], access_token: "page-tok-101" },
            { id: "102", name: "Second Page", tasks: ["CREATE_CONTENT"], access_token: "page-tok-102" },
          ],
        },
      };
    }
    return { status: 404, json: {} };
  };

  const { adapter } = makeAdapter();
  const pages = await adapter.connectAll("auth-code");

  assert.equal(pages.length, 2);
  assert.deepEqual(
    pages.map((p) => ({ id: p.externalId, name: p.displayName, tok: p.accessToken, exp: p.expiresAt })),
    [
      { id: "101", name: "Main Page", tok: "page-tok-101", exp: null },
      { id: "102", name: "Second Page", tok: "page-tok-102", exp: null },
    ],
  );
  assert.equal(calls[2]!.headers.authorization, "Bearer long-user-tok");
});

test("connectAll falls back to /me/assigned_pages for SUAT when /me/accounts is empty", async () => {
  handler = (req) => {
    if (req.path.startsWith("/graph/v27.0/oauth/access_token?")) {
      return { json: { access_token: "suat-tok" } };
    }
    if (req.path.startsWith("/graph/v27.0/me/accounts?")) {
      return { json: { data: [] } };
    }
    if (req.path.startsWith("/graph/v27.0/me/assigned_pages?")) {
      return { json: { data: [{ id: "202", name: "Assigned Page", access_token: "page-tok-202" }] } };
    }
    return { status: 404, json: {} };
  };

  const { adapter } = makeAdapter();
  const pages = await adapter.connectAll("suat-code");
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.externalId, "202");
  assert.equal(pages[0]!.displayName, "Assigned Page");
  assert.equal(pages[0]!.accessToken, "page-tok-202");
  assert.equal(pages[0]!.expiresAt, null);
});

test("checkToken succeeds for valid Page token and throws reauth_required on code 190", async () => {
  const { adapter } = makeAdapter();
  handler = () => ({ json: { id: "101", name: "Main Page" } });
  await adapter.checkToken("page-tok");
  assert.equal(calls[0]!.path, "/graph/v27.0/me?fields=id%2Cname");
  assert.equal(calls[0]!.headers.authorization, "Bearer page-tok");

  handler = () => ({ status: 400, json: { error: { type: "OAuthException", code: 190, message: "Invalid OAuth access token" } } });
  await assert.rejects(
    () => adapter.checkToken("bad-tok"),
    (e: unknown) => e instanceof PlatformError && e.code === "reauth_required",
  );
});

test("publish reel via file_url: start -> rupload file_url header -> finish -> revokes token -> permalink", async () => {
  const store = memoryGrantStore();
  const { adapter } = makeAdapter({ store, uploadMode: "url" });
  const refs: (string | null)[] = [];
  let seenFileUrl = "";

  handler = (req) => {
    if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
      const form = new URLSearchParams(req.body);
      if (form.get("upload_phase") === "start") {
        return { json: { video_id: "reel-1", upload_url: `${base}/rupload/video-upload/v27.0/reel-1` } };
      }
      if (form.get("upload_phase") === "finish") {
        assert.equal(form.get("video_id"), "reel-1");
        assert.equal(form.get("video_state"), "PUBLISHED");
        assert.equal(form.get("description"), "Reel caption #fb");
        assert.equal(form.get("title"), "Reel title");
        return { json: { success: true } };
      }
    }
    if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-1") {
      assert.equal(req.headers.authorization, "OAuth page-tok");
      seenFileUrl = String(req.headers.file_url ?? "");
      assert.equal(req.body, "", "file_url upload sends no binary body");
      return { json: { success: true } };
    }
    if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-1?")) {
      return { json: { status: { video_status: "ready" }, permalink_url: "/reel/reel-1/" } };
    }
    return { status: 404, json: {} };
  };

  const res = await adapter.publish({
    tokens: { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES },
    accountExternalId: "101",
    videoPath: videoMp4,
    videoMime: "video/mp4",
    fields: { format: "reel", caption: "Reel caption #fb", title: "Reel title" },
    onRemoteRef: (r) => void refs.push(r),
  });

  assert.deepEqual(res, { externalId: "reel-1", url: "https://www.facebook.com/reel/reel-1/" });
  assert.deepEqual(refs, ["reel-1"]);
  assert.match(seenFileUrl, /^https:\/\/media\.example\.com\/media\/[A-Za-z0-9_-]+$/);
  const token = seenFileUrl.split("/media/")[1]!;
  assert.equal(await store.consume(token), null, "temporary media token must be revoked after publish");
});

test("publish reel via binary rupload streams bytes, rejects untrusted upload_url host, and clears remoteRef on HTTP 400", async () => {
  // 1) Happy path binary rupload (with untrusted upload_url ignored in favor of endpoints.rupload)
  {
    calls.length = 0;
    const { adapter } = makeAdapter({ uploadMode: "rupload", withMedia: false });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        const form = new URLSearchParams(req.body);
        if (form.get("upload_phase") === "start") {
          return { json: { video_id: "reel-bin", upload_url: "https://evil.example.com/steal" } };
        }
        return { json: { success: true } };
      }
      if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-bin") {
        assert.equal(req.headers.authorization, "OAuth page-tok");
        assert.equal(req.headers.offset, "0");
        assert.equal(req.headers["content-type"], "application/octet-stream");
        assert.equal(req.body, "fake-facebook-video-bytes");
        return { json: { success: true } };
      }
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-bin?")) {
        return { json: { permalink_url: "https://www.facebook.com/watch/?v=reel-bin" } };
      }
      return { status: 404, json: {} };
    };

    const res = await adapter.publish({
      tokens: { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES },
      accountExternalId: "101",
      videoPath: videoMp4,
      fields: { format: "reel", caption: "Binary reel" },
    });
    assert.deepEqual(res, { externalId: "reel-bin", url: "https://www.facebook.com/watch/?v=reel-bin" });
  }

  // 2) HTTP 400 non-retriable upload error clears remoteRef
  {
    calls.length = 0;
    const refs: (string | null)[] = [];
    const { adapter } = makeAdapter({ uploadMode: "rupload", withMedia: false });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        return { json: { video_id: "reel-400" } };
      }
      if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-400") {
        return { status: 400, json: { debug_info: { retriable: false, message: "ProcessingFailedError" } } };
      }
      return { status: 404, json: {} };
    };

    await assert.rejects(
      () =>
        adapter.publish({
          tokens: { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES },
          accountExternalId: "101",
          videoPath: videoMp4,
          fields: { format: "reel", caption: "Bad upload" },
          onRemoteRef: (r) => void refs.push(r),
        }),
      (e: unknown) => e instanceof PlatformError && e.code === "facebook_upload_failed" && !e.retryable,
    );
    assert.deepEqual(refs, ["reel-400", null]);
  }
});

test("publish video mode via graph-video uses file_url, polls status, revokes token, and fails without mediaUrls", async () => {
  const tokens = { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES };

  // Missing mediaUrls -> not_configured
  const { adapter: noMedia } = makeAdapter({ withMedia: false });
  await assert.rejects(
    () => noMedia.publish({ tokens, accountExternalId: "101", videoPath: videoMp4, fields: { format: "video", caption: "Long video" } }),
    (e: unknown) => e instanceof PlatformError && e.code === "not_configured",
  );

  // Happy path via graph-video
  const store = memoryGrantStore();
  const { adapter } = makeAdapter({ store });
  let polls = 0;
  let capturedFileUrl = "";

  handler = (req) => {
    if (req.method === "POST" && req.path === "/graph-video/v27.0/101/videos") {
      assert.equal(req.headers.authorization, "Bearer page-tok");
      const form = new URLSearchParams(req.body);
      capturedFileUrl = form.get("file_url") ?? "";
      assert.equal(form.get("title"), "Full talk");
      assert.equal(form.get("description"), "Long description");
      return { json: { id: "vid-999" } };
    }
    if (req.method === "GET" && req.path.startsWith("/graph/v27.0/vid-999?")) {
      polls++;
      return {
        json: {
          status: {
            uploading_phase: { status: polls < 2 ? "in_progress" : "complete" },
            video_status: polls < 2 ? "processing" : "ready",
          },
          permalink_url: "/101/videos/vid-999/",
        },
      };
    }
    return { status: 404, json: {} };
  };

  const res = await adapter.publish({
    tokens,
    accountExternalId: "101",
    videoPath: videoMp4,
    videoMime: "video/mp4",
    fields: { format: "video", title: "Full talk", caption: "Long description" },
  });

  assert.deepEqual(res, { externalId: "vid-999", url: "https://www.facebook.com/101/videos/vid-999/" });
  assert.equal(polls, 2);
  const token = capturedFileUrl.split("/media/")[1]!;
  assert.equal(await store.consume(token), null, "temporary media token must be revoked after Page Video completes");
});

test("publish reel resumes from remoteRef: already ready/published skips finish; upload complete goes straight to finish", async () => {
  const tokens = { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES };

  // 1) Already published/ready -> returns permalink without calling finish or start
  {
    calls.length = 0;
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-done?")) {
        return { json: { status: { video_status: "ready" }, permalink_url: "/reel/reel-done/" } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({
      tokens,
      accountExternalId: "101",
      videoPath: videoMp4,
      remoteRef: "reel-done",
      fields: { format: "reel", caption: "Done" },
    });
    assert.deepEqual(res, { externalId: "reel-done", url: "https://www.facebook.com/reel/reel-done/" });
    assert.equal(calls.length, 1);
  }

  // 2) Upload complete -> skips start & rupload, goes straight to finish
  {
    calls.length = 0;
    const { adapter } = makeAdapter();
    handler = (req) => {
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-up?")) {
        return { json: { status: { uploading_phase: { status: "complete" }, video_status: "processing" }, permalink_url: "/reel/reel-up/" } };
      }
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        const form = new URLSearchParams(req.body);
        assert.equal(form.get("upload_phase"), "finish");
        assert.equal(form.get("video_id"), "reel-up");
        return { json: { success: true } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({
      tokens,
      accountExternalId: "101",
      videoPath: videoMp4,
      remoteRef: "reel-up",
      fields: { format: "reel", caption: "Finish only" },
    });
    assert.equal(res.externalId, "reel-up");
    assert.equal(calls.filter((c) => c.path.startsWith("/rupload")).length, 0);
  }
});

test("error classification: code 100 OAuthException is sanitized facebook_error; code 190 / 401 is reauth_required", () => {
  const paramErr = facebookError(400, {
    error: {
      type: "OAuthException",
      code: 100,
      error_subcode: 1363030,
      error_user_msg: "Failed to fetch https://media.example.com/media/abcDEF0123456789_-xyz?access_token=secret1",
      message: "Invalid param fb_exchange_token=secret2 client_secret=secret3",
    },
  });
  assert.equal(paramErr.code, "facebook_error");
  assert.equal(paramErr.retryable, false);
  assert.match(paramErr.message, /code 100, subcode 1363030/);
  assert.match(paramErr.message, /\/media\/<redacted>/);
  assert.doesNotMatch(paramErr.message, /secret1|secret2|secret3/);

  const expiredErr = facebookError(400, { error: { type: "OAuthException", code: 190, message: "Expired token" } });
  assert.equal(expiredErr.code, "reauth_required");

  const unauthErr = facebookError(401, { error: { message: "Unauthorized" } });
  assert.equal(unauthErr.code, "reauth_required");

  assert.equal(facebookUploadMode({}), "rupload");
  assert.equal(facebookUploadMode({ FACEBOOK_UPLOAD_MODE: "rupload" }), "rupload");
  assert.equal(facebookUploadMode({ FACEBOOK_UPLOAD_MODE: "auto" }), "auto");
  assert.equal(facebookUploadMode({ FACEBOOK_UPLOAD_MODE: "url" }), "url");
  assert.equal(facebookUploadMode({ FACEBOOK_UPLOAD_MODE: "invalid" }), "rupload");
  assert.equal(facebookRuploadMaxMb({ FACEBOOK_RUPLOAD_MAX_MB: "25" }), 25);
  assert.equal(facebookRuploadMaxMb({ INSTAGRAM_RUPLOAD_MAX_MB: "20" }), 20);
  assert.equal(getAdapter("FACEBOOK").platform, "FACEBOOK");
});

test("publish reel upload modes: default rupload uses binary even with mediaUrls; auto switches by size; url requires mediaUrls", async () => {
  const tokens = { accessToken: "page-tok", refreshToken: null, expiresAt: null, scopes: FACEBOOK_SCOPES };

  // 1) Default (FACEBOOK_UPLOAD_MODE unset -> "rupload"): uses binary rupload even when mediaUrls is configured and file > ruploadMaxMb
  {
    calls.length = 0;
    const store = memoryGrantStore();
    const { adapter } = makeAdapter({ store, ruploadMaxMb: 0.000001 });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        const form = new URLSearchParams(req.body);
        if (form.get("upload_phase") === "start") {
          return { json: { video_id: "reel-def", upload_url: `${base}/rupload/video-upload/v27.0/reel-def` } };
        }
        return { json: { success: true } };
      }
      if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-def") {
        assert.equal(req.headers.file_url, undefined, "default rupload mode must not send file_url");
        assert.equal(req.headers["content-type"], "application/octet-stream");
        assert.equal(req.body, "fake-facebook-video-bytes");
        return { json: { success: true } };
      }
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-def?")) {
        return { json: { permalink_url: "/reel/reel-def/" } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({
      tokens,
      accountExternalId: "101",
      videoPath: videoMp4,
      fields: { format: "reel", caption: "Default rupload" },
    });
    assert.deepEqual(res, { externalId: "reel-def", url: "https://www.facebook.com/reel/reel-def/" });
  }

  // 2) Explicit "auto" mode: uses file_url when file > ruploadMaxMb and mediaUrls is set, and revokes token
  {
    calls.length = 0;
    const store = memoryGrantStore();
    const { adapter } = makeAdapter({ store, uploadMode: "auto", ruploadMaxMb: 0.000001 });
    let seenFileUrl = "";
    handler = (req) => {
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        const form = new URLSearchParams(req.body);
        if (form.get("upload_phase") === "start") {
          return { json: { video_id: "reel-auto-url", upload_url: `${base}/rupload/video-upload/v27.0/reel-auto-url` } };
        }
        return { json: { success: true } };
      }
      if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-auto-url") {
        seenFileUrl = String(req.headers.file_url ?? "");
        assert.equal(req.body, "");
        return { json: { success: true } };
      }
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-auto-url?")) {
        return { json: { permalink_url: "/reel/reel-auto-url/" } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({
      tokens,
      accountExternalId: "101",
      videoPath: videoMp4,
      fields: { format: "reel", caption: "Auto large" },
    });
    assert.equal(res.externalId, "reel-auto-url");
    assert.match(seenFileUrl, /^https:\/\/media\.example\.com\/media\/[A-Za-z0-9_-]+$/);
    assert.equal(await store.consume(seenFileUrl.split("/media/")[1]!), null);
  }

  // 3) Explicit "auto" mode: uses binary rupload when file <= ruploadMaxMb even with mediaUrls set
  {
    calls.length = 0;
    const { adapter } = makeAdapter({ uploadMode: "auto", ruploadMaxMb: 15 });
    handler = (req) => {
      if (req.method === "POST" && req.path === "/graph/v27.0/101/video_reels") {
        const form = new URLSearchParams(req.body);
        if (form.get("upload_phase") === "start") {
          return { json: { video_id: "reel-auto-bin", upload_url: `${base}/rupload/video-upload/v27.0/reel-auto-bin` } };
        }
        return { json: { success: true } };
      }
      if (req.method === "POST" && req.path === "/rupload/video-upload/v27.0/reel-auto-bin") {
        assert.equal(req.headers.file_url, undefined);
        assert.equal(req.headers["content-type"], "application/octet-stream");
        assert.equal(req.body, "fake-facebook-video-bytes");
        return { json: { success: true } };
      }
      if (req.method === "GET" && req.path.startsWith("/graph/v27.0/reel-auto-bin?")) {
        return { json: { permalink_url: "/reel/reel-auto-bin/" } };
      }
      return { status: 404, json: {} };
    };
    const res = await adapter.publish({
      tokens,
      accountExternalId: "101",
      videoPath: videoMp4,
      fields: { format: "reel", caption: "Auto small" },
    });
    assert.equal(res.externalId, "reel-auto-bin");
  }

  // 4) Explicit "url" mode without mediaUrls fails with not_configured
  {
    const { adapter } = makeAdapter({ uploadMode: "url", withMedia: false });
    await assert.rejects(
      () =>
        adapter.publish({
          tokens,
          accountExternalId: "101",
          videoPath: videoMp4,
          fields: { format: "reel", caption: "Url without media" },
        }),
      (e: unknown) => e instanceof PlatformError && e.code === "not_configured",
    );
  }
});
