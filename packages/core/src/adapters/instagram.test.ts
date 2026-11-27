// Instagram login tested against a LOCAL fake of the Meta endpoints. Nothing here reaches Instagram.
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createInstagramAdapter, instagramError, INSTAGRAM_SCOPES } from "./instagram";

let server: Server;
let base: string;
const calls: { method: string; path: string; body: string }[] = [];
let behavior: (path: string, body: string) => { status?: number; json: unknown } = () => ({ json: {} });

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ method: req.method ?? "", path: req.url ?? "", body });
      const out = behavior(req.url ?? "", body);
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
  process.env.INSTAGRAM_APP_ID = "ig-app-id";
  process.env.INSTAGRAM_APP_SECRET = "ig-app-secret";
  process.env.INSTAGRAM_REDIRECT_URI = "http://localhost:3000/api/oauth/instagram/callback";
  delete process.env.INSTAGRAM_API_VERSION;
});

const adapter = () => createInstagramAdapter({ auth: `${base}/authorize`, token: `${base}/oauth/access_token`, graph: base });

test("auth URL carries the Instagram app ID, the two scopes and the state", () => {
  const url = new URL(adapter().getAuthUrl("state123"));
  assert.equal(url.pathname, "/authorize");
  assert.equal(url.searchParams.get("client_id"), "ig-app-id");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), "state123");
  assert.equal(url.searchParams.get("redirect_uri"), process.env.INSTAGRAM_REDIRECT_URI);
  assert.deepEqual(url.searchParams.get("scope")?.split(","), INSTAGRAM_SCOPES);
});

test("redirect URI falls back to APP_URL; missing credentials give a readable error", () => {
  delete process.env.INSTAGRAM_REDIRECT_URI;
  process.env.APP_URL = "https://fanout.example.com/";
  assert.equal(
    new URL(adapter().getAuthUrl("s")).searchParams.get("redirect_uri"),
    "https://fanout.example.com/api/oauth/instagram/callback",
  );
  delete process.env.INSTAGRAM_APP_ID;
  assert.throws(() => adapter().getAuthUrl("s"), /INSTAGRAM_APP_ID/);
});

function happyPath(path: string) {
  if (path.startsWith("/oauth/access_token")) {
    return { json: { data: [{ access_token: "short-token", user_id: "111", permissions: INSTAGRAM_SCOPES.join(",") }] } };
  }
  if (path.startsWith("/access_token")) return { json: { access_token: "long-token", token_type: "bearer", expires_in: 5183944 } };
  if (path.includes("/me?")) return { json: { data: [{ user_id: "17841400000000000", username: "my_account" }] } };
  return { status: 404, json: {} };
}

test("connect: code, short token, long-lived token (60 days), account", async () => {
  behavior = happyPath;
  const acc = await adapter().connect("the-code#_");

  assert.equal(acc.accessToken, "long-token");
  assert.equal(acc.refreshToken, null);
  assert.equal(acc.externalId, "17841400000000000");
  assert.equal(acc.displayName, "my_account");
  const days = ((acc.expiresAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
  assert.ok(days > 59 && days < 61, `expected about 60 days, got ${days}`);

  const form = new URLSearchParams(calls[0].body);
  assert.equal(calls[0].method, "POST");
  assert.equal(form.get("code"), "the-code", "the #_ suffix is removed");
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("client_secret"), "ig-app-secret");

  const long = new URL(calls[1].path, base);
  assert.equal(long.searchParams.get("grant_type"), "ig_exchange_token");
  assert.equal(long.searchParams.get("access_token"), "short-token");
  assert.equal(long.searchParams.get("client_secret"), "ig-app-secret");

  assert.ok(calls[2].path.startsWith("/v27.0/me?"), "API version is pinned");
  assert.equal(new URL(calls[2].path, base).searchParams.get("access_token"), "long-token");
});

test("connect also understands the flat (non-array) response shape", async () => {
  behavior = (path) => {
    if (path.startsWith("/oauth/access_token")) return { json: { access_token: "s", user_id: 1, permissions: INSTAGRAM_SCOPES } };
    if (path.startsWith("/access_token")) return { json: { access_token: "l", expires_in: 100 } };
    return { json: { user_id: "222", username: "flat" } };
  };
  const acc = await adapter().connect("c");
  assert.equal(acc.externalId, "222");
  assert.equal(acc.displayName, "flat");
});

test("connect refuses when a permission was not granted", async () => {
  behavior = (path) =>
    path.startsWith("/oauth/access_token")
      ? { json: { data: [{ access_token: "s", user_id: "1", permissions: "instagram_business_basic" }] } }
      : { json: {} };
  await assert.rejects(adapter().connect("c"), (e: { code?: string }) => e.code === "scope_denied");
  assert.equal(calls.length, 1, "stops before asking for the long-lived token");
});

test("a used or expired code is explained in plain language", async () => {
  behavior = () => ({ status: 400, json: { error_type: "OAuthException", code: 400, error_message: "Matching code was not found or was already used" } });
  await assert.rejects(adapter().connect("c"), (e: { code?: string; message: string }) => e.code === "code_used" && /Start the connection again/.test(e.message));
});

test("refresh returns a new 60-day token and keeps no refresh token", async () => {
  behavior = () => ({ json: { access_token: "renewed", token_type: "bearer", expires_in: 5184000 } });
  const t = await adapter().refreshToken("old-token");
  assert.equal(t.accessToken, "renewed");
  const url = new URL(calls[0].path, base);
  assert.equal(url.pathname, "/refresh_access_token");
  assert.equal(url.searchParams.get("grant_type"), "ig_refresh_token");
  assert.equal(url.searchParams.get("access_token"), "old-token");
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("error mapping: rejected login is not retryable, outages are", () => {
  const auth = instagramError(400, { error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } });
  assert.equal(auth.code, "reauth_required");
  assert.equal(auth.retryable, false);
  assert.equal(instagramError(503, {}).retryable, true);
});

test("publishing is not implemented yet", async () => {
  await assert.rejects(adapter().publish({} as never), /not supported yet/);
});
