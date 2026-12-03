import {
  decrypt,
  encrypt,
  PlatformError,
  prisma,
  tiktokAdapter,
  type RefreshedTokens,
  type TikTokCreatorInfo,
} from "@fanout/core";

/** Refresh if the access token is expired or expires within 5 minutes. */
export const TIKTOK_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface TikTokAccountRecord {
  id: string;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

export interface TikTokCreatorInfoStore {
  findAccount(accountId?: string): Promise<TikTokAccountRecord | null>;
  saveTokens(
    accountId: string,
    tokens: { accessTokenEnc: string; refreshTokenEnc: string | null; expiresAt: Date | null; scopes: string[] },
  ): Promise<void>;
  saveAuthError(accountId: string, message: string, at: Date): Promise<void>;
}

export interface TikTokCreatorInfoDeps {
  store: TikTokCreatorInfoStore;
  refresh(refreshToken: string): Promise<RefreshedTokens>;
  creatorInfo(accessToken: string): Promise<TikTokCreatorInfo>;
  encrypt(plain: string): string;
  decrypt(enc: string): string;
  now?(): Date;
}

export type TikTokCreatorInfoResult =
  | { ok: true; info: TikTokCreatorInfo }
  | { ok: false; status: number; error: string; reauthRequired?: boolean };

export const prismaTikTokCreatorInfoStore: TikTokCreatorInfoStore = {
  async findAccount(accountId) {
    if (accountId) {
      return prisma.platformAccount.findFirst({
        where: { id: accountId, platform: "TIKTOK" },
        select: { id: true, accessTokenEnc: true, refreshTokenEnc: true, expiresAt: true, scopes: true },
      });
    }
    return prisma.platformAccount.findFirst({
      where: { platform: "TIKTOK" },
      orderBy: { createdAt: "asc" },
      select: { id: true, accessTokenEnc: true, refreshTokenEnc: true, expiresAt: true, scopes: true },
    });
  },

  async saveTokens(accountId, tokens) {
    await prisma.platformAccount.update({
      where: { id: accountId },
      data: { ...tokens, authError: null, authErrorAt: null },
    });
  },

  async saveAuthError(accountId, message, at) {
    await prisma.platformAccount.update({
      where: { id: accountId },
      data: { authError: message, authErrorAt: at },
    });
  },
};

function defaultDeps(): TikTokCreatorInfoDeps {
  return {
    store: prismaTikTokCreatorInfoStore,
    refresh: (r) => tiktokAdapter.refresh(r),
    creatorInfo: (t) => tiktokAdapter.creatorInfo(t),
    encrypt,
    decrypt,
  };
}

/**
 * Loads TikTok creator_info for the requested (or first connected) TikTok account.
 * Refreshes and atomically persists rotated refresh tokens if the access token is near expiry.
 */
export async function loadTikTokCreatorInfo(
  accountId?: string,
  deps: TikTokCreatorInfoDeps = defaultDeps(),
): Promise<TikTokCreatorInfoResult> {
  const account = await deps.store.findAccount(accountId);
  if (!account) {
    return { ok: false, status: 404, error: "TikTok account not found. Connect it first." };
  }

  const now = deps.now?.() ?? new Date();
  let accessToken = account.accessTokenEnc ? deps.decrypt(account.accessTokenEnc) : null;
  const refreshToken = account.refreshTokenEnc ? deps.decrypt(account.refreshTokenEnc) : null;

  const needsRefresh =
    !accessToken || !account.expiresAt || account.expiresAt.getTime() - now.getTime() <= TIKTOK_REFRESH_MARGIN_MS;

  if (needsRefresh) {
    if (!refreshToken) {
      const msg = "No TikTok refresh token stored. Reconnect the account.";
      await deps.store.saveAuthError(account.id, msg, now);
      return { ok: false, status: 401, error: msg, reauthRequired: true };
    }
    try {
      const refreshed = await deps.refresh(refreshToken);
      accessToken = refreshed.accessToken;
      const nextRefresh = refreshed.refreshToken !== undefined ? refreshed.refreshToken : refreshToken;
      const nextScopes = refreshed.scopes?.length ? refreshed.scopes : account.scopes;
      await deps.store.saveTokens(account.id, {
        accessTokenEnc: deps.encrypt(accessToken),
        refreshTokenEnc: nextRefresh ? deps.encrypt(nextRefresh) : null,
        expiresAt: refreshed.expiresAt,
        scopes: nextScopes,
      });
    } catch (err) {
      if (err instanceof PlatformError && err.code === "reauth_required") {
        await deps.store.saveAuthError(account.id, err.message, now);
        return { ok: false, status: 401, error: err.message, reauthRequired: true };
      }
      const status = err instanceof PlatformError && err.retryable ? 503 : 502;
      const message = err instanceof Error ? err.message : "Could not refresh the TikTok login.";
      return { ok: false, status, error: message };
    }
  }

  try {
    const info = await deps.creatorInfo(accessToken!);
    return { ok: true, info };
  } catch (err) {
    if (err instanceof PlatformError && err.code === "reauth_required") {
      await deps.store.saveAuthError(account.id, err.message, now);
      return { ok: false, status: 401, error: err.message, reauthRequired: true };
    }
    const status = err instanceof PlatformError && err.retryable ? 503 : 502;
    const message = err instanceof Error ? err.message : "Could not load TikTok creator info.";
    return { ok: false, status, error: message };
  }
}
