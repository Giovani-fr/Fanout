// Instagram Unified Login tested against a LOCAL fake of the Meta endpoints. Nothing here reaches Instagram.
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createInstagramAdapter,
  instagramError,
  instagramRuploadMaxMb,
  instagramUploadMode,
  parseMediaPublicUrl,
  INSTAGRAM_SCOPES,
} from "./instagram";

let server: Server;
let base: string;
const calls: { method: string; path: string; auth: string | undefined }[] = [];
let behavior: (path: string) => { status?: number; json: unknown } = () => ({ json: {} });

before(async () => {
  server = createServer((req, res) => {
    calls.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization });
    const out = behavior(req.url ?? "");
    res.writeHead(out.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(out.json));
    req.resume();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

beforeEach(() => {
  calls.length = 0;
  process.env.META_APP_ID = "meta-app-id";
  process.env.META_APP_SECRET = "meta-app-secret";
  process.env.INSTAGRAM_CONFIG_ID = "config-123";
  process.env.INSTAGRAM_REDIRECT_URI = "http://localhost:3000/api/oauth/instagram/callback";
  delete process.env.INSTAGRAM_API_VERSION;
});

const adapter = () => createInstagramAdapter({ auth: `${base}/dialog/oauth`, graph: base, rupload: base });

test("login URL carries the Meta app ID, the config_id and the state, and no scope", () => {
  const url = new URL(adapter().getAuthUrl("state123"));
  assert.equal(url.pathname, "/dialog/oauth");
  assert.equal(url.searchParams.get("client_id"), "meta-app-id");
  assert.equal(url.searchParams.get("config_id"), "config-123");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), "state123");
  assert.equal(url.searchParams.get("redirect_uri"), process.env.INSTAGRAM_REDIRECT_URI);
  assert.equal(url.searchParams.has("scope"), false, "config_id replaces scope");
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("redirect URI falls back to APP_URL; missing settings give a readable error", () => {
  delete process.env.INSTAGRAM_REDIRECT_URI;
  process.env.APP_URL = "https://fanout.example.com/";
  assert.equal(
    new URL(adapter().getAuthUrl("s")).searchParams.get("redirect_uri"),
    "https://fanout.example.com/api/oauth/instagram/callback",
  );
  delete process.env.INSTAGRAM_CONFIG_ID;
  assert.throws(() => adapter().getAuthUrl("s"), /INSTAGRAM_CONFIG_ID/);
  process.env.INSTAGRAM_CONFIG_ID = "c";
  delete process.env.META_APP_ID;
  assert.throws(() => adapter().getAuthUrl("s"), /META_APP_ID/);
});

function happyPath(path: string) {
  if (path.startsWith("/v27.0/oauth/access_token")) return { json: { access_token: "suat-token", token_type: "bearer" } };
  if (path.startsWith("/v27.0/me/assigned_instagram_accounts")) {
    return { json: { data: [{ id: "17841400000000000", username: "my_account" }] } };
  }
  return { status: 404, json: {} };
}

test("connect: one code exchange, then the accounts shared with the app", async () => {
  behavior = happyPath;
  const acc = await adapter().connect("the-code");

  assert.equal(acc.accessToken, "suat-token");
  assert.equal(acc.refreshToken, null);
  assert.equal(acc.externalId, "17841400000000000");
  assert.equal(acc.displayName, "my_account");
  assert.equal(acc.expiresAt, null, "no expires_in means the token does not expire");
  assert.deepEqual(acc.scopes, INSTAGRAM_SCOPES);

  assert.equal(calls.length, 2, "no short-lived to long-lived step");
  const exchange = new URL(calls[0].path, base);
  assert.equal(calls[0].method, "GET");
  assert.equal(exchange.pathname, "/v27.0/oauth/access_token");
  assert.equal(exchange.searchParams.get("client_id"), "meta-app-id");
  assert.equal(exchange.searchParams.get("client_secret"), "meta-app-secret");
  assert.equal(exchange.searchParams.get("code"), "the-code");
  assert.equal(exchange.searchParams.get("redirect_uri"), process.env.INSTAGRAM_REDIRECT_URI);

  const accounts = new URL(calls[1].path, base);
  assert.equal(accounts.pathname, "/v27.0/me/assigned_instagram_accounts");
  assert.equal(accounts.searchParams.get("fields"), "id,username");
  assert.equal(accounts.searchParams.has("access_token"), false, "the token travels in a header, not in the URL");
  assert.equal(calls[1].auth, "Bearer suat-token");
});

test("connectAll keeps every shared account, all with the same token", async () => {
  behavior = (path) =>
    path.includes("/oauth/access_token")
      ? { json: { access_token: "suat", expires_in: 5184000 } }
      : { json: { data: [{ id: "1", username: "a" }, { id: 2, username: "b" }, { id: "3" }] } };
  const all = await adapter().connectAll("c");
  assert.deepEqual(all.map((a) => [a.externalId, a.displayName]), [["1", "a"], ["2", "b"], ["3", "3"]]);
  assert.ok(all.every((a) => a.accessToken === "suat"));
  const days = ((all[0].expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
  assert.ok(days > 59 && days < 61, `expected about 60 days, got ${days}`);
});

test("API version can be overridden", async () => {
  process.env.INSTAGRAM_API_VERSION = "v30.0";
  behavior = () => ({ json: { access_token: "t", data: [{ id: "1", username: "u" }] } });
  await adapter().connect("c");
  assert.ok(calls.every((c) => c.path.startsWith("/v30.0/")));
});

test("no shared account gives a clear next step", async () => {
  behavior = (path) => (path.includes("/oauth/access_token") ? { json: { access_token: "t" } } : { json: { data: [] } });
  await assert.rejects(adapter().connect("c"), (e: { code?: string; message: string }) => e.code === "no_account" && /business portfolio/.test(e.message));
});

test("a used or expired code is explained in plain language", async () => {
  behavior = () => ({ status: 400, json: { error: { message: "This authorization code has been used.", type: "OAuthException", code: 100 } } });
  await assert.rejects(adapter().connect("c"), (e: { code?: string; message: string }) => e.code === "code_used" && /Start the connection again/.test(e.message));
  assert.equal(calls.length, 1, "stops at the failed exchange");
});

test("error mapping: wrong account type, rejected login, OAuthException code 100 vs 190, outages", () => {
  const type = instagramError(400, { error: { message: "(#10) Access is denied because the instagram account type is not business or creator.", code: 10 } });
  assert.equal(type.code, "no_account");

  const auth190 = instagramError(400, { error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } });
  assert.equal(auth190.code, "reauth_required");
  assert.equal(auth190.retryable, false);

  const auth401 = instagramError(401, { error: { message: "Unauthorized", code: 999 } });
  assert.equal(auth401.code, "reauth_required");

  // Meta returns type="OAuthException" for parameter/media errors too (e.g. code 100): must NOT trigger reauth_required.
  const paramErr = instagramError(400, {
    error: {
      message: "Invalid parameter",
      type: "OAuthException",
      code: 100,
      error_subcode: 2207052,
      error_user_title: "Media download failed",
      error_user_msg: "Could not download https://demo.trycloudflare.com/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
  });
  assert.equal(paramErr.code, "instagram_error");
  assert.equal(paramErr.retryable, false);
  assert.match(paramErr.message, /code 100, subcode 2207052/);
  assert.match(paramErr.message, /Media download failed/);
  assert.match(paramErr.message, /Could not download/);
  assert.match(paramErr.message, /\/media\/<redacted>/);
  assert.ok(!paramErr.message.includes("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), "must never leak media tokens");

  assert.equal(instagramError(503, {}).retryable, true);
  assert.equal(instagramError(429, {}).retryable, true);
});

test("checkToken: passes for a working token, reports a rejected one as reauth_required", async () => {
  behavior = () => ({ json: { data: [{ id: "1" }] } });
  await adapter().checkToken("good");
  assert.equal(calls[0].auth, "Bearer good");

  behavior = () => ({ status: 400, json: { error: { message: "Error validating access token: The session has been invalidated.", type: "OAuthException", code: 190 } } });
  await assert.rejects(adapter().checkToken("bad"), (e: { code?: string }) => e.code === "reauth_required");

  behavior = () => ({ status: 503, json: {} });
  await assert.rejects(adapter().checkToken("x"), (e: { retryable?: boolean }) => e.retryable === true);
});

test("MEDIA_PUBLIC_URL requires https:// and strips trailing slashes; invalid values warn and return null", () => {
  const warnings: string[] = [];
  assert.equal(parseMediaPublicUrl(undefined, (m) => warnings.push(m)), null);
  assert.equal(parseMediaPublicUrl("   ", (m) => warnings.push(m)), null);
  assert.equal(warnings.length, 0);

  assert.equal(parseMediaPublicUrl("https://fanout.example.com/", (m) => warnings.push(m)), "https://fanout.example.com");
  assert.equal(parseMediaPublicUrl("https://demo.trycloudflare.com///", (m) => warnings.push(m)), "https://demo.trycloudflare.com");
  assert.equal(warnings.length, 0);

  assert.equal(parseMediaPublicUrl("http://localhost:3100", (m) => warnings.push(m)), null);
  assert.equal(parseMediaPublicUrl("not a url", (m) => warnings.push(m)), null);
  assert.equal(warnings.length, 2);
});

test("INSTAGRAM_UPLOAD_MODE and INSTAGRAM_RUPLOAD_MAX_MB parse safely with MEDIA_PUBLIC_URL-aware defaults", () => {
  // Without MEDIA_PUBLIC_URL: defaults to rupload
  assert.equal(instagramUploadMode({}), "rupload");
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "http://localhost:3100" }), "rupload");
  assert.equal(instagramUploadMode({ INSTAGRAM_UPLOAD_MODE: "invalid" }), "rupload");

  // With valid https:// MEDIA_PUBLIC_URL and unset/invalid INSTAGRAM_UPLOAD_MODE: defaults to url
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "https://fanout.example.com" }), "url");
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "https://fanout.example.com", INSTAGRAM_UPLOAD_MODE: "" }), "url");
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "https://fanout.example.com", INSTAGRAM_UPLOAD_MODE: "invalid" }), "url");

  // Explicit opt-ins always win
  assert.equal(instagramUploadMode({ INSTAGRAM_UPLOAD_MODE: "url" }), "url");
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "https://fanout.example.com", INSTAGRAM_UPLOAD_MODE: "auto" }), "auto");
  assert.equal(instagramUploadMode({ MEDIA_PUBLIC_URL: "https://fanout.example.com", INSTAGRAM_UPLOAD_MODE: "RUPLOAD" }), "rupload");
  assert.equal(instagramUploadMode({ INSTAGRAM_UPLOAD_MODE: "AUTO" }), "auto");

  assert.equal(instagramRuploadMaxMb({}), 15);
  assert.equal(instagramRuploadMaxMb({ INSTAGRAM_RUPLOAD_MAX_MB: "25" }), 25);
  assert.equal(instagramRuploadMaxMb({ INSTAGRAM_RUPLOAD_MAX_MB: "0" }), 15);
  assert.equal(instagramRuploadMaxMb({ INSTAGRAM_RUPLOAD_MAX_MB: "abc" }), 15);
});
