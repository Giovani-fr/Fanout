import { PlatformError } from "@fanout/core";

/**
 * The Instagram token (system user token from Unified Login) has no documented refresh call. By default it
 * does not expire, but it stops working if the client removes the app from the portfolio or moves the account.
 * So the worker does not renew anything: it checks that the token still works and flags the account when not.
 */
export interface CheckAccount {
  id: string;
  accessTokenEnc: string | null;
  /** Null when the configuration makes the token non-expiring. */
  expiresAt: Date | null;
}

export interface TokenCheckStore {
  listInstagram(): Promise<CheckAccount[]>;
  /** The login works: clears any previous problem. */
  saveOk(id: string, at: Date): Promise<void>;
  saveError(id: string, message: string, at: Date): Promise<void>;
}

export interface TokenCheckDeps {
  store: TokenCheckStore;
  /** Throws PlatformError when the token does not work. */
  check(accessToken: string): Promise<void>;
  decrypt(enc: string): string;
  now?(): Date;
}

export interface CheckSummary {
  ok: number;
  rejected: number;
  /** Instagram was unreachable: nothing is changed, the next run tries again. */
  unreachable: number;
}

/** Checks every Instagram account. Safe to run as often as you like. */
export async function checkTokens(deps: TokenCheckDeps): Promise<CheckSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const summary: CheckSummary = { ok: 0, rejected: 0, unreachable: 0 };
  // Accounts shared in the same login hold the same token: one call per distinct token.
  const results = new Map<string, PlatformError | null>();

  for (const account of await deps.store.listInstagram()) {
    if (!account.accessTokenEnc) {
      await deps.store.saveError(account.id, "No login is stored for this account.", now);
      summary.rejected++;
      continue;
    }
    if (account.expiresAt && account.expiresAt.getTime() <= now.getTime()) {
      await deps.store.saveError(account.id, "The login expired.", now);
      summary.rejected++;
      continue;
    }

    const token = deps.decrypt(account.accessTokenEnc);
    if (!results.has(token)) {
      try {
        await deps.check(token);
        results.set(token, null);
      } catch (e) {
        results.set(token, e instanceof PlatformError ? e : new PlatformError("unexpected", (e as Error)?.message ?? String(e), true));
      }
    }
    const failure = results.get(token) ?? null;

    if (!failure) {
      await deps.store.saveOk(account.id, now);
      summary.ok++;
    } else if (failure.retryable) {
      summary.unreachable++;
    } else {
      await deps.store.saveError(account.id, failure.message.slice(0, 300), now);
      summary.rejected++;
    }
  }
  return summary;
}
