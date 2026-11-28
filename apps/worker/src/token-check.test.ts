// Token check tested with a simulated Instagram and an in-memory store. Nothing here reaches Instagram.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlatformError } from "@fanout/core";
import { checkTokens, type CheckAccount, type TokenCheckDeps } from "./token-check";

const NOW = new Date("2026-11-27T12:00:00Z");
const daysAhead = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function setup(accounts: Partial<CheckAccount>[], check?: (t: string) => Promise<void>) {
  const list: CheckAccount[] = accounts.map((a, i) => ({ id: `a${i}`, accessTokenEnc: "enc:tok", expiresAt: null, ...a }));
  const ok: string[] = [];
  const errors: Record<string, string> = {};
  const seen: string[] = [];
  const deps: TokenCheckDeps = {
    store: {
      listInstagram: async () => list,
      saveOk: async (id) => void ok.push(id),
      saveError: async (id, m) => void (errors[id] = m),
    },
    check:
      check ??
      (async (t) => {
        seen.push(t);
      }),
    decrypt: (s) => s.replace(/^enc:/, ""),
    now: () => NOW,
  };
  return { deps, ok, errors, seen };
}

test("a working token clears the account's problem", async () => {
  const s = setup([{}]);
  assert.deepEqual(await checkTokens(s.deps), { ok: 1, rejected: 0, unreachable: 0 });
  assert.deepEqual(s.ok, ["a0"]);
  assert.deepEqual(s.seen, ["tok"], "the stored token is decrypted before the call");
});

test("a rejected token is flagged with Instagram's explanation", async () => {
  const s = setup([{}], async () => {
    throw new PlatformError("reauth_required", "Instagram rejected the stored login. Reconnect the account.");
  });
  assert.deepEqual(await checkTokens(s.deps), { ok: 0, rejected: 1, unreachable: 0 });
  assert.match(s.errors.a0, /Reconnect/);
  assert.equal(s.ok.length, 0);
});

test("when Instagram is down nothing changes: no error saved, no problem cleared", async () => {
  const s = setup([{}], async () => {
    throw new PlatformError("instagram_unavailable", "down", true);
  });
  assert.deepEqual(await checkTokens(s.deps), { ok: 0, rejected: 0, unreachable: 1 });
  assert.deepEqual(s.errors, {});
  assert.deepEqual(s.ok, []);
});

test("an expired date or a missing token is flagged without calling Instagram", async () => {
  const s = setup([{ expiresAt: daysAhead(-1) }, { accessTokenEnc: null }]);
  assert.deepEqual(await checkTokens(s.deps), { ok: 0, rejected: 2, unreachable: 0 });
  assert.equal(s.seen.length, 0);
  assert.match(s.errors.a0, /expired/);
  assert.match(s.errors.a1, /No login/);
});

test("a token with a future date or no date at all is checked", async () => {
  const s = setup([{ expiresAt: daysAhead(10) }, { expiresAt: null, accessTokenEnc: "enc:other" }]);
  assert.deepEqual(await checkTokens(s.deps), { ok: 2, rejected: 0, unreachable: 0 });
  assert.deepEqual(s.seen, ["tok", "other"]);
});

test("accounts sharing one token cause a single call and share the result", async () => {
  const s = setup([{}, {}, {}]);
  assert.deepEqual(await checkTokens(s.deps), { ok: 3, rejected: 0, unreachable: 0 });
  assert.deepEqual(s.seen, ["tok"]);
});
