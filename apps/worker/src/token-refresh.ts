import { PlatformError, type TokenSet } from "@fanout/core";

/**
 * Instagram long-lived tokens last 60 days and cannot be refreshed once expired.
 * Renew when the token is this old, which leaves about a month of retries if Meta is unreachable.
 */
export const RENEW_AFTER_DAYS = 30;
/** Meta only accepts a refresh for tokens that are at least 24 hours old. */
const MIN_TOKEN_AGE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RefreshAccount {
  id: string;
  accessTokenEnc: string | null;
  expiresAt: Date | null;
  tokenRefreshedAt: Date | null;
}

export interface TokenRefreshStore {
  listInstagram(): Promise<RefreshAccount[]>;
  saveRefreshed(id: string, data: { accessTokenEnc: string; expiresAt: Date | null; at: Date }): Promise<void>;
  saveError(id: string, message: string, at: Date): Promise<void>;
}

export interface TokenRefreshDeps {
  store: TokenRefreshStore;
  refresh(accessToken: string): Promise<TokenSet>;
  encrypt(plain: string): string;
  decrypt(enc: string): string;
  now?(): Date;
}

export function isRenewalDue(a: RefreshAccount, now: Date): boolean {
  const age = a.tokenRefreshedAt ? now.getTime() - a.tokenRefreshedAt.getTime() : Infinity;
  if (age < MIN_TOKEN_AGE_MS) return false;
  return age >= RENEW_AFTER_DAYS * DAY_MS;
}

export interface RefreshSummary {
  refreshed: number;
  failed: number;
  skipped: number;
}

/** Renews every Instagram token that is due. Safe to run as often as you like. */
export async function refreshDueTokens(deps: TokenRefreshDeps): Promise<RefreshSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const summary: RefreshSummary = { refreshed: 0, failed: 0, skipped: 0 };

  for (const account of await deps.store.listInstagram()) {
    if (!account.accessTokenEnc) {
      await deps.store.saveError(account.id, "No login is stored for this account.", now);
      summary.failed++;
      continue;
    }
    // Past the 60 days Meta no longer accepts a refresh: only reconnecting helps.
    if (account.expiresAt && account.expiresAt.getTime() <= now.getTime()) {
      await deps.store.saveError(account.id, "The login expired before it could be renewed.", now);
      summary.failed++;
      continue;
    }
    if (!isRenewalDue(account, now)) {
      summary.skipped++;
      continue;
    }
    try {
      const fresh = await deps.refresh(deps.decrypt(account.accessTokenEnc));
      if (!fresh.accessToken) throw new PlatformError("refresh_failed", "Instagram did not return a token.");
      await deps.store.saveRefreshed(account.id, {
        accessTokenEnc: deps.encrypt(fresh.accessToken),
        expiresAt: fresh.expiresAt,
        at: now,
      });
      summary.refreshed++;
    } catch (e) {
      // Not fatal: the same account is tried again on the next run.
      const message = e instanceof PlatformError ? e.message : `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
      await deps.store.saveError(account.id, message.slice(0, 300), now);
      summary.failed++;
    }
  }
  return summary;
}
