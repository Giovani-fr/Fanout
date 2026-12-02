// TikTok OAuth v2 tested against a LOCAL fake HTTP server. Nothing here reaches TikTok.
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTikTokAdapter, TIKTOK_SCOPES, tiktokError } from "./tiktok";
import { PlatformError } from "./types";

interface RecordedCall {
  method: string;
  path: string;
  contentType: string | undefined;
  auth: string | undefined;
  body: string;
}

let server: Server;
let base: string;
const calls: RecordedCall[] = [];
let behavior: (call: RecordedCall) => { status?: number; json: unknown } = () => ({ json: {} });

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const record: RecordedCall = {
        method: req.method ?? "",
        path: req.url ?? "",
        contentType: req.headers["content-type"],
        auth: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      calls.push(record);
      const out = behavior(record);
      res.writeHead(out.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

beforeEach(() => {
  calls.length = 0;
  process.env.TIKTOK_CLIENT_KEY = "tt-client-key";
  process.env.TIKTOK_CLIENT_SECRET = "tt-client-secret";
  process.env.TIKTOK_REDIRECT_URI = "https://fanout.example.com/api/oauth/tiktok/callback";
});

const adapter = () => createTikTokAdapter({ auth: `${base}/v2/auth/authorize/`, api: base });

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
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.path, "/v2/oauth/token/");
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

  behavior = () => ({
    status: 500,
    json: { error: { code: "internal_error", message: "Upstream error" } },
  });
  await assert.rejects(
    () => adapter().refresh("ref-1"),
    (e: unknown) => e instanceof PlatformError && e.retryable === true,
  );

  behavior = () => ({
    status: 429,
    json: { error: { code: "rate_limit_exceeded", message: "Slow down" } },
  });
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
  assert.match(calls[0]!.contentType ?? "", /application\/x-www-form-urlencoded/);
  const form = new URLSearchParams(calls[0]!.body);
  assert.equal(form.get("client_key"), "tt-client-key");
  assert.equal(form.get("client_secret"), "tt-client-secret");
  assert.equal(form.get("token"), "tok-to-revoke");
});

test("publish stub, status stub and TikTok error formats", async () => {
  await assert.rejects(
    () =>
      adapter().publish({
        tokens: { accessToken: "a", refreshToken: "r", expiresAt: null, scopes: [] },
        videoPath: "/tmp/v.mp4",
        fields: {},
      }),
    (e: unknown) => e instanceof PlatformError && e.code === "not_implemented",
  );
  assert.equal(await adapter().status({ accessToken: "a", refreshToken: null, expiresAt: null, scopes: [] }, "id"), "unknown");

  const apiErr = tiktokError(401, { error: { code: "access_token_invalid", message: "bad token" } });
  assert.equal(apiErr.code, "reauth_required");
  assert.equal(apiErr.retryable, false);

  const oauthErr = tiktokError(400, { error: "invalid_client", error_description: "wrong secret" });
  assert.equal(oauthErr.code, "not_configured");
});
