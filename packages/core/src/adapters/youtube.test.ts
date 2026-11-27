import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { youtubeAdapter, YOUTUBE_SCOPES } from "./youtube";

beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = "client-id";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_REDIRECT_URI = "http://localhost:3000/api/oauth/youtube/callback";
});

test("auth URL asks for offline access, consent and the right scopes", () => {
  const url = new URL(youtubeAdapter.getAuthUrl("state123"));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("state"), "state123");
  assert.equal(url.searchParams.get("redirect_uri"), process.env.GOOGLE_REDIRECT_URI);
  assert.deepEqual(url.searchParams.get("scope")?.split(" "), YOUTUBE_SCOPES);
});

test("redirect URI falls back to APP_URL", () => {
  delete process.env.GOOGLE_REDIRECT_URI;
  process.env.APP_URL = "https://fanout.example.com/";
  const url = new URL(youtubeAdapter.getAuthUrl("s"));
  assert.equal(url.searchParams.get("redirect_uri"), "https://fanout.example.com/api/oauth/youtube/callback");
});

test("missing credentials give a readable error", () => {
  delete process.env.GOOGLE_CLIENT_ID;
  assert.throws(() => youtubeAdapter.getAuthUrl("s"), /GOOGLE_CLIENT_ID/);
});
