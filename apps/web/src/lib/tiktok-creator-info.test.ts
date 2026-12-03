import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError, type TikTokCreatorInfo } from "@fanout/core";
import {
  loadTikTokCreatorInfo,
  type TikTokAccountRecord,
  type TikTokCreatorInfoDeps,
  type TikTokCreatorInfoStore,
} from "./tiktok-creator-info";

const NOW = new Date("2026-12-02T12:00:00Z");

const SAMPLE_INFO: TikTokCreatorInfo = {
  creatorAvatarUrl: "https://cdn.example.com/a.jpg",
  creatorUsername: "creator_demo",
  creatorNickname: "Creator Demo",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: false,
  maxVideoPostDurationSec: 600,
};

function setup(
  account: TikTokAccountRecord | null,
  overrides: Partial<TikTokCreatorInfoDeps> = {},
) {
  const savedTokens: unknown[] = [];
  const authErrors: { accountId: string; message: string; at: Date }[] = [];
  let refreshCalls = 0;
  let infoCalls = 0;

  const store: TikTokCreatorInfoStore = {
    findAccount: async () => account,
    saveTokens: async (_id, t) => void savedTokens.push(t),
    saveAuthError: async (accountId, message, at) => void authErrors.push({ accountId, message, at }),
  };

  const deps: TikTokCreatorInfoDeps = {
    store,
    refresh: async (r) => {
      refreshCalls++;
      return {
        accessToken: `fresh-from-${r}`,
        refreshToken: "rotated-refresh-2",
        expiresAt: new Date(NOW.getTime() + 86_400_000),
        scopes: ["user.info.basic", "video.publish"],
      };
    },
    creatorInfo: async () => {
      infoCalls++;
      return SAMPLE_INFO;
    },
    encrypt: (s) => `enc:${s}`,
    decrypt: (s) => s.replace(/^enc:/, ""),
    now: () => NOW,
    ...overrides,
  };

  return { deps, savedTokens, authErrors, counts: () => ({ refreshCalls, infoCalls }) };
}

test("returns 404 when no TikTok account is connected", async () => {
  const s = setup(null);
  const res = await loadTikTokCreatorInfo("missing", s.deps);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.status, 404);
});

test("uses valid access token directly without refreshing when expiry is beyond 5 min margin", async () => {
  const s = setup({
    id: "acc1",
    accessTokenEnc: "enc:valid-token",
    refreshTokenEnc: "enc:ref-1",
    expiresAt: new Date(NOW.getTime() + 60 * 60_000),
    scopes: ["user.info.basic"],
  });

  const res = await loadTikTokCreatorInfo("acc1", s.deps);
  assert.deepEqual(res, { ok: true, info: SAMPLE_INFO });
  assert.equal(s.counts().refreshCalls, 0);
  assert.equal(s.counts().infoCalls, 1);
  assert.deepEqual(s.savedTokens, []);
});

test("refreshes expiring token and atomically persists rotated refreshToken", async () => {
  let tokenUsedForInfo = "";
  const s = setup(
    {
      id: "acc1",
      accessTokenEnc: "enc:almost-expired",
      refreshTokenEnc: "enc:old-refresh",
      expiresAt: new Date(NOW.getTime() + 2 * 60_000), // within 5 min margin
      scopes: ["user.info.basic"],
    },
    {
      creatorInfo: async (t) => {
        tokenUsedForInfo = t;
        return SAMPLE_INFO;
      },
    },
  );

  const res = await loadTikTokCreatorInfo("acc1", s.deps);
  assert.deepEqual(res, { ok: true, info: SAMPLE_INFO });
  assert.equal(tokenUsedForInfo, "fresh-from-old-refresh");
  assert.equal(s.savedTokens.length, 1);
  assert.deepEqual(s.savedTokens[0], {
    accessTokenEnc: "enc:fresh-from-old-refresh",
    refreshTokenEnc: "enc:rotated-refresh-2",
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    scopes: ["user.info.basic", "video.publish"],
  });
  assert.deepEqual(s.authErrors, []);
});

test("records authError and returns 401 reauthRequired when refresh fails with reauth_required", async () => {
  const s = setup(
    {
      id: "acc1",
      accessTokenEnc: "enc:expired",
      refreshTokenEnc: "enc:revoked-refresh",
      expiresAt: new Date(NOW.getTime() - 10_000),
      scopes: ["user.info.basic"],
    },
    {
      refresh: async () => {
        throw new PlatformError("reauth_required", "TikTok rejected the stored login. Reconnect the account.");
      },
    },
  );

  const res = await loadTikTokCreatorInfo("acc1", s.deps);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 401);
    assert.equal(res.reauthRequired, true);
  }
  assert.equal(s.authErrors.length, 1);
  assert.equal(s.authErrors[0]!.accountId, "acc1");
  assert.equal(s.counts().infoCalls, 0);
});

test("records authError and returns 401 reauthRequired when creatorInfo rejects the token", async () => {
  const s = setup(
    {
      id: "acc1",
      accessTokenEnc: "enc:revoked-access",
      refreshTokenEnc: "enc:ref-1",
      expiresAt: new Date(NOW.getTime() + 60 * 60_000),
      scopes: ["user.info.basic"],
    },
    {
      creatorInfo: async () => {
        throw new PlatformError("reauth_required", "TikTok rejected the stored login.");
      },
    },
  );

  const res = await loadTikTokCreatorInfo("acc1", s.deps);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 401);
    assert.equal(res.reauthRequired, true);
  }
  assert.equal(s.authErrors.length, 1);
  assert.equal(s.authErrors[0]!.accountId, "acc1");
});
