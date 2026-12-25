import { test, before } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { isPublicPath, middleware } from "./middleware";
import { createSessionToken, SESSION_COOKIE, SESSION_TTL_MS } from "./lib/session";

before(() => {
  process.env.SESSION_SECRET = "x".repeat(40);
  delete process.env.SESSION_TTL_DAYS;
});

function makeRequest(path: string, sessionCookie?: string): NextRequest {
  const headers = new Headers();
  if (sessionCookie !== undefined) {
    headers.set("cookie", `${SESSION_COOKIE}=${sessionCookie}`);
  }
  return new NextRequest(`https://example.test${path}`, { headers });
}

test("isPublicPath only allows exact public routes", () => {
  for (const path of ["/", "/login", "/terms", "/privacy", "/api/health", "/api/auth/login"]) {
    assert.equal(isPublicPath(path), true, `expected ${path} to be public`);
  }

  for (const path of [
    "//",
    "/accounts",
    "/posts",
    "/posts/new",
    "/posts/123",
    "/login/extra",
    "/terms/extra",
    "/privacy/extra",
    "/api/posts",
    "/api/accounts/1",
    "/api/uploads",
    "/api/auth/logout",
    "/api/tiktok/creator-info",
    "/api/oauth/tiktok/start",
  ]) {
    assert.equal(isPublicPath(path), false, `expected ${path} to be protected`);
  }
});

test("root '/' passes without session cookie", async () => {
  const res = await middleware(makeRequest("/"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
});

test("root '/' still renews an aging valid session cookie", async () => {
  const agingToken = await createSessionToken(Date.now() - SESSION_TTL_MS * 0.6);
  const res = await middleware(makeRequest("/", agingToken));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  assert.ok(res.headers.get("set-cookie")?.includes(`${SESSION_COOKIE}=`));
});

test("public pages and public API endpoints pass without session cookie", async () => {
  for (const path of ["/login", "/terms", "/privacy", "/api/health", "/api/auth/login"]) {
    const res = await middleware(makeRequest(path));
    assert.equal(res.status, 200, `expected ${path} to pass`);
    assert.equal(res.headers.get("location"), null);
  }
});

test("protected pages redirect to /login without session cookie", async () => {
  for (const path of ["/accounts", "/posts", "/posts/new", "/posts/abc-123", "/anything-else"]) {
    const res = await middleware(makeRequest(path));
    assert.equal(res.status, 307, `expected ${path} to redirect`);
    assert.equal(res.headers.get("location"), "https://example.test/login");
  }
});

test("protected API routes return 401 without session cookie", async () => {
  for (const path of [
    "/api/posts",
    "/api/posts/abc-123",
    "/api/accounts/1",
    "/api/uploads",
    "/api/adapt",
    "/api/tiktok/creator-info",
    "/api/oauth/tiktok/start",
    "/api/auth/logout",
  ]) {
    const res = await middleware(makeRequest(path));
    assert.equal(res.status, 401, `expected ${path} to return 401`);
    assert.deepEqual(await res.json(), { error: "unauthorized" });
  }
});

test("protected routes pass with a valid session cookie", async () => {
  const token = await createSessionToken();
  for (const path of ["/accounts", "/posts/new", "/posts/abc-123", "/api/posts", "/api/tiktok/creator-info"]) {
    const res = await middleware(makeRequest(path, token));
    assert.equal(res.status, 200, `expected ${path} to pass with valid session`);
    assert.equal(res.headers.get("location"), null);
  }
});

test("protected routes reject tampered or expired session cookies", async () => {
  const expired = await createSessionToken(Date.now() - SESSION_TTL_MS - 1000);
  const pageRes = await middleware(makeRequest("/accounts", expired));
  assert.equal(pageRes.status, 307);
  assert.equal(pageRes.headers.get("location"), "https://example.test/login");

  const apiRes = await middleware(makeRequest("/api/posts", "invalid.token"));
  assert.equal(apiRes.status, 401);
});
