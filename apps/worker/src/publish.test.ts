// Publishing logic tested with a SIMULATED adapter and an in-memory store.
// Nothing here talks to YouTube, Redis or Postgres.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError, type PlatformAdapter, type PublishInput } from "@fanout/core";
import { processTarget, MAX_TOTAL_ATTEMPTS, type PublishDeps, type PublishStore, type TargetRecord } from "./publish";

function setup(overrides: Partial<TargetRecord> = {}, publish: (i: PublishInput) => Promise<{ externalId: string; url: string }> = async () => ({ externalId: "sim1", url: "https://sim.example/watch/sim1" })) {
  const target: TargetRecord = {
    id: "t1",
    postId: "p1",
    platform: "YOUTUBE",
    status: "PENDING",
    attempts: 0,
    fields: { title: "Recipe tutorial" },
    videoPath: "/data/uploads/videos/v.mp4",
    videoMime: "video/mp4",
    remoteRef: null,
    account: { id: "a1", externalId: "acc-ext-1", accessTokenEnc: "enc:old", refreshTokenEnc: "enc:refresh", expiresAt: new Date(0), scopes: [] },
    ...overrides,
  };
  const log: string[] = [];
  const saved: unknown[] = [];
  let claimed = false;
  const store: PublishStore = {
    load: async () => target,
    claim: async () => (claimed ? false : (claimed = true)),
    progress: async (_id, p) => void log.push(`progress:${p}`),
    saveRemoteRef: async (_id, ref) => void log.push(`ref:${ref}`),
    saveTokens: async (_a, t) => void saved.push(t),
    markPublished: async (_id, r) => void log.push(`published:${r.url}`),
    markError: async (_id, code, msg) => void log.push(`error:${code}:${msg}`),
    markRetrying: async (_id, code) => void log.push(`retrying:${code}`),
  };
  const adapter = { platform: "YOUTUBE", publish } as unknown as PlatformAdapter; // the simulated adapter
  const deps: PublishDeps = {
    store,
    getAdapter: () => adapter,
    encrypt: (s) => `enc:${s}`,
    decrypt: (s) => s.replace(/^enc:/, ""),
    fileExists: async () => true,
    now: () => new Date("2026-11-27T10:00:00Z"),
  };
  return { deps, log, saved, target };
}

test("publishes, reports progress, clears authError and stores the link", async () => {
  const cleared: string[] = [];
  const { deps, log } = setup({}, async (i) => {
    i.onProgress?.(50);
    i.onProgress?.(100);
    return { externalId: "sim1", url: "https://sim.example/watch/sim1" };
  });
  deps.store.clearAuthError = async (accountId) => void cleared.push(accountId);
  assert.deepEqual(await processTarget("t1", deps, { isLastAttempt: false }), { type: "published", postId: "p1" });
  assert.ok(log.includes("progress:50"));
  assert.ok(log.includes("published:https://sim.example/watch/sim1"));
  assert.deepEqual(cleared, ["a1"]);
});

test("decrypts tokens for the adapter and stores refreshed ones encrypted", async () => {
  let seen: PublishInput | undefined;
  const { deps, saved } = setup({}, async (i) => {
    seen = i;
    await i.onTokens?.({ accessToken: "new-access", refreshToken: "refresh", expiresAt: new Date(1), scopes: ["s"] });
    return { externalId: "x", url: "u" };
  });
  await processTarget("t1", deps, { isLastAttempt: false });
  assert.equal(seen?.tokens.accessToken, "old");
  assert.equal(seen?.tokens.refreshToken, "refresh");
  assert.equal(seen?.fields.mimeType, "video/mp4");
  assert.deepEqual(saved[0], { accessTokenEnc: "enc:new-access", refreshTokenEnc: "enc:refresh", expiresAt: new Date(1), scopes: ["s"] });
});

test("already published targets are not published twice", async () => {
  const { deps, log } = setup({ status: "PUBLISHED" });
  assert.deepEqual(await processTarget("t1", deps, { isLastAttempt: false }), { type: "skipped" });
  assert.equal(log.length, 0);
});

test("a second worker cannot claim the same target", async () => {
  const { deps } = setup();
  await processTarget("t1", deps, { isLastAttempt: false });
  const again = setup();
  again.deps.store.claim = async () => false;
  assert.deepEqual(await processTarget("t1", again.deps, { isLastAttempt: false }), { type: "skipped" });
});

test("quota error: waits until the reset instead of failing", async () => {
  const resetAt = new Date("2026-11-28T08:00:00Z");
  const { deps, log } = setup({}, async () => {
    throw new PlatformError("quota_exceeded", "Quota used up.", true, resetAt);
  });
  const out = await processTarget("t1", deps, { isLastAttempt: true });
  assert.equal(out.type, "retry");
  assert.equal(out.type === "retry" && out.delayMs, resetAt.getTime() - new Date("2026-11-27T10:00:00Z").getTime());
  assert.ok(log.includes("retrying:quota_exceeded"));
});

test("quota waits stop after the total attempt ceiling", async () => {
  const { deps, log } = setup({ attempts: MAX_TOTAL_ATTEMPTS - 1 }, async () => {
    throw new PlatformError("quota_exceeded", "Quota used up.", true, new Date("2026-11-28T08:00:00Z"));
  });
  assert.equal((await processTarget("t1", deps, { isLastAttempt: false })).type, "failed");
  assert.ok(log.some((l) => l.startsWith("error:quota_exceeded")));
});

test("network error retries with backoff, then fails on the last attempt", async () => {
  const fail = async () => {
    throw new PlatformError("network", "Connection lost.", true);
  };
  const first = setup({}, fail);
  const r1 = await processTarget("t1", first.deps, { isLastAttempt: false });
  assert.equal(r1.type === "retry" && r1.delayMs, undefined);
  const last = setup({}, fail);
  assert.equal((await processTarget("t1", last.deps, { isLastAttempt: true })).type, "failed");
  assert.ok(last.log.some((l) => l.startsWith("error:network")));
});

test("permanent errors fail at once with a readable message", async () => {
  const { deps, log } = setup({}, async () => {
    throw new PlatformError("invalid_metadata", "YouTube rejected the title.");
  });
  assert.deepEqual(await processTarget("t1", deps, { isLastAttempt: false }), { type: "failed" });
  assert.ok(log.includes("error:invalid_metadata:YouTube rejected the title."));
});

test("unexpected exceptions become a retryable, readable error", async () => {
  const { deps, log } = setup({}, async () => {
    throw new Error("boom");
  });
  assert.equal((await processTarget("t1", deps, { isLastAttempt: true })).type, "failed");
  assert.ok(log.some((l) => l.includes("Unexpected error: boom")));
});

test("missing video or account fail without calling the adapter", async () => {
  let called = false;
  const noVideo = setup({ videoPath: null }, async () => ((called = true), { externalId: "x", url: "u" }));
  await processTarget("t1", noVideo.deps, { isLastAttempt: false });
  assert.ok(noVideo.log.some((l) => l.startsWith("error:video_missing")));
  const noAccount = setup({ account: null });
  await processTarget("t1", noAccount.deps, { isLastAttempt: false });
  assert.ok(noAccount.log.some((l) => l.startsWith("error:no_account")));
  assert.equal(called, false);
});

test("passes the account ID and the saved reference to the adapter, and saves new references before going on", async () => {
  let seen: PublishInput | undefined;
  const { deps, log } = setup({ remoteRef: "container-1" }, async (i) => {
    seen = i;
    await i.onRemoteRef?.("container-2");
    log.push("after-ref");
    return { externalId: "x", url: "u" };
  });
  await processTarget("t1", deps, { isLastAttempt: false });
  assert.equal(seen?.accountExternalId, "acc-ext-1");
  assert.equal(seen?.remoteRef, "container-1");
  assert.deepEqual(log.filter((l) => l.startsWith("ref:") || l === "after-ref"), ["ref:container-2", "after-ref"]);
});

test("refreshes expired TikTok token via adapter.refresh and persists the rotated refreshToken", async () => {
  let refreshCalledWith: string | undefined;
  let publishedToken: string | null | undefined;
  const authErrors: { accountId: string; message: string }[] = [];
  const nextExpiry = new Date("2026-11-28T10:00:00Z");

  const { deps, saved } = setup({ platform: "TIKTOK" }, async (i) => {
    publishedToken = i.tokens.accessToken;
    return { externalId: "tt-1", url: "https://www.tiktok.com/" };
  });
  deps.store.saveAuthError = async (accountId, message) => void authErrors.push({ accountId, message });
  deps.getAdapter = () =>
    ({
      platform: "TIKTOK",
      refresh: async (ref: string) => {
        refreshCalledWith = ref;
        return { accessToken: "tt-fresh-access", refreshToken: "tt-rotated-refresh", expiresAt: nextExpiry, scopes: ["video.publish"] };
      },
      publish: async (i: PublishInput) => {
        publishedToken = i.tokens.accessToken;
        return { externalId: "tt-1", url: "https://www.tiktok.com/" };
      },
    }) as unknown as PlatformAdapter;

  const out = await processTarget("t1", deps, { isLastAttempt: false });
  assert.deepEqual(out, { type: "published", postId: "p1" });
  assert.equal(refreshCalledWith, "refresh");
  assert.equal(publishedToken, "tt-fresh-access");
  assert.deepEqual(saved, [
    {
      accessTokenEnc: "enc:tt-fresh-access",
      refreshTokenEnc: "enc:tt-rotated-refresh",
      expiresAt: nextExpiry,
      scopes: ["video.publish"],
    },
  ]);
  assert.deepEqual(authErrors, []);
});

test("records authError on the account when adapter.refresh fails with reauth_required", async () => {
  const authErrors: { accountId: string; message: string; at: Date }[] = [];
  const { deps, log } = setup({ platform: "TIKTOK" });
  deps.store.saveAuthError = async (accountId, message, at) => void authErrors.push({ accountId, message, at });
  deps.getAdapter = () =>
    ({
      platform: "TIKTOK",
      refresh: async () => {
        throw new PlatformError("reauth_required", "TikTok rejected the stored login. Reconnect the account.");
      },
      publish: async () => {
        throw new Error("should not publish after refresh fails");
      },
    }) as unknown as PlatformAdapter;

  const out = await processTarget("t1", deps, { isLastAttempt: false });
  assert.deepEqual(out, { type: "failed" });
  assert.equal(authErrors.length, 1);
  assert.equal(authErrors[0]!.accountId, "a1");
  assert.match(authErrors[0]!.message, /Reconnect/);
  assert.ok(log.some((l) => l.startsWith("error:reauth_required:")));
});

test("refreshes Threads token automatically when <= 7 days remain and skips refresh when plenty of time remains", async () => {
  const now = new Date("2026-12-05T10:00:00Z");
  const fiveDaysFromNow = new Date(now.getTime() + 5 * 86_400_000);
  const thirtyDaysFromNow = new Date(now.getTime() + 30 * 86_400_000);
  const sixtyDaysFromNow = new Date(now.getTime() + 60 * 86_400_000);

  // Within 7 days -> triggers refresh and persists new token + expiresAt
  {
    let refreshCalledWith: string | undefined;
    let publishedWith: string | null | undefined;
    const { deps, saved } = setup({
      platform: "THREADS",
      account: {
        id: "th-1",
        externalId: "9001",
        accessTokenEnc: "enc:th-long-old",
        refreshTokenEnc: "enc:th-long-old",
        expiresAt: fiveDaysFromNow,
        scopes: ["threads_basic", "threads_content_publish"],
      },
    });
    deps.now = () => now;
    deps.getAdapter = () =>
      ({
        platform: "THREADS",
        refreshBeforeExpiryMs: 7 * 86_400_000,
        refresh: async (tok: string) => {
          refreshCalledWith = tok;
          return { accessToken: "th-long-new", refreshToken: "th-long-new", expiresAt: sixtyDaysFromNow };
        },
        publish: async (i: PublishInput) => {
          publishedWith = i.tokens.accessToken;
          return { externalId: "m-1", url: "https://www.threads.net/@u/post/1" };
        },
      }) as unknown as PlatformAdapter;

    const out = await processTarget("t1", deps, { isLastAttempt: false });
    assert.deepEqual(out, { type: "published", postId: "p1" });
    assert.equal(refreshCalledWith, "th-long-old");
    assert.equal(publishedWith, "th-long-new");
    assert.deepEqual(saved, [
      {
        accessTokenEnc: "enc:th-long-new",
        refreshTokenEnc: "enc:th-long-new",
        expiresAt: sixtyDaysFromNow,
        scopes: ["threads_basic", "threads_content_publish"],
      },
    ]);
  }

  // 30 days remaining -> skips refresh and publishes directly
  {
    let refreshed = false;
    const { deps, saved } = setup({
      platform: "THREADS",
      account: {
        id: "th-1",
        externalId: "9001",
        accessTokenEnc: "enc:th-long-valid",
        refreshTokenEnc: "enc:th-long-valid",
        expiresAt: thirtyDaysFromNow,
        scopes: ["threads_basic", "threads_content_publish"],
      },
    });
    deps.now = () => now;
    deps.getAdapter = () =>
      ({
        platform: "THREADS",
        refreshBeforeExpiryMs: 7 * 86_400_000,
        refresh: async () => {
          refreshed = true;
          return { accessToken: "x", refreshToken: "x", expiresAt: sixtyDaysFromNow };
        },
        publish: async () => ({ externalId: "m-2", url: "https://www.threads.net/@u/post/2" }),
      }) as unknown as PlatformAdapter;

    const out = await processTarget("t1", deps, { isLastAttempt: false });
    assert.deepEqual(out, { type: "published", postId: "p1" });
    assert.equal(refreshed, false);
    assert.equal(saved.length, 0);
  }
});
