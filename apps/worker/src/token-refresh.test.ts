// Token renewal tested with a simulated Instagram refresh and an in-memory store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError, type TokenSet } from "@fanout/core";
import {
  isRenewalDue,
  refreshDueTokens,
  RENEW_AFTER_DAYS,
  type RefreshAccount,
  type TokenRefreshDeps,
} from "./token-refresh";

const NOW = new Date("2026-11-27T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const daysAhead = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function setup(accounts: Partial<RefreshAccount>[], refresh?: (t: string) => Promise<TokenSet>) {
  const list: RefreshAccount[] = accounts.map((a, i) => ({
    id: `a${i}`,
    accessTokenEnc: "enc:old",
    expiresAt: daysAhead(30),
    tokenRefreshedAt: daysAgo(RENEW_AFTER_DAYS + 1),
    ...a,
  }));
  const saved: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const seen: string[] = [];
  const deps: TokenRefreshDeps = {
    store: {
      listInstagram: async () => list,
      saveRefreshed: async (id, d) => void (saved[id] = d),
      saveError: async (id, m) => void (errors[id] = m),
    },
    refresh:
      refresh ??
      (async (t) => {
        seen.push(t);
        return { accessToken: "new-token", refreshToken: null, expiresAt: daysAhead(60), scopes: [] };
      }),
    encrypt: (s) => `enc:${s}`,
    decrypt: (s) => s.replace(/^enc:/, ""),
    now: () => NOW,
  };
  return { deps, saved, errors, seen };
}

test("renews a token that is old enough, stores it encrypted and clears the error", async () => {
  const s = setup([{}]);
  assert.deepEqual(await refreshDueTokens(s.deps), { refreshed: 1, failed: 0, skipped: 0 });
  assert.deepEqual(s.seen, ["old"], "the stored token is decrypted before the call");
  assert.deepEqual(s.saved.a0, { accessTokenEnc: "enc:new-token", expiresAt: daysAhead(60), at: NOW });
});

test("a recent token is left alone (no call to Instagram)", async () => {
  const s = setup([{ tokenRefreshedAt: daysAgo(5) }]);
  assert.deepEqual(await refreshDueTokens(s.deps), { refreshed: 0, failed: 0, skipped: 1 });
  assert.equal(s.seen.length, 0);
});

test("due exactly at the threshold; never inside the first 24 hours", () => {
  const acc = (tokenRefreshedAt: Date | null): RefreshAccount => ({ id: "x", accessTokenEnc: "e", expiresAt: null, tokenRefreshedAt });
  assert.equal(isRenewalDue(acc(daysAgo(RENEW_AFTER_DAYS)), NOW), true);
  assert.equal(isRenewalDue(acc(daysAgo(RENEW_AFTER_DAYS - 1)), NOW), false);
  assert.equal(isRenewalDue(acc(new Date(NOW.getTime() - 3_600_000)), NOW), false);
  assert.equal(isRenewalDue(acc(null), NOW), true, "unknown age counts as due");
});

test("a failed renewal is recorded for the screen and does not stop the other accounts", async () => {
  let n = 0;
  const s = setup([{}, {}], async () => {
    if (n++ === 0) throw new PlatformError("instagram_unavailable", "Instagram is temporarily unavailable (HTTP 503).", true);
    return { accessToken: "ok", refreshToken: null, expiresAt: daysAhead(60), scopes: [] };
  });
  assert.deepEqual(await refreshDueTokens(s.deps), { refreshed: 1, failed: 1, skipped: 0 });
  assert.match(s.errors.a0, /temporarily unavailable/);
  assert.ok(s.saved.a1);
});

test("an expired token is not sent to Instagram: the screen asks to reconnect", async () => {
  const s = setup([{ expiresAt: daysAgo(1) }]);
  assert.deepEqual(await refreshDueTokens(s.deps), { refreshed: 0, failed: 1, skipped: 0 });
  assert.equal(s.seen.length, 0);
  assert.match(s.errors.a0, /expired/);
});

test("unexpected exceptions are also reported instead of crashing the run", async () => {
  const s = setup([{}], async () => {
    throw new Error("boom");
  });
  assert.equal((await refreshDueTokens(s.deps)).failed, 1);
  assert.match(s.errors.a0, /Unexpected error: boom/);
});
