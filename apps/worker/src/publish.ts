import { access } from "node:fs/promises";
import { PlatformError, type PlatformAdapter, type PublishFields, type TokenSet } from "@fanout/core";

/** Everything the publisher needs about one target. Plain data: the DB lives behind PublishStore. */
export interface TargetRecord {
  id: string;
  postId: string;
  platform: string;
  status: "PENDING" | "UPLOADING" | "PUBLISHED" | "ERROR";
  attempts: number;
  fields: PublishFields;
  videoPath: string | null;
  videoMime: string | null;
  /** Work an earlier attempt left on the platform (Instagram container). */
  remoteRef: string | null;
  account: {
    id: string;
    externalId: string;
    accessTokenEnc: string | null;
    refreshTokenEnc: string | null;
    expiresAt: Date | null;
    scopes: string[];
  } | null;
}

export interface PublishStore {
  load(targetId: string): Promise<TargetRecord | null>;
  /** Atomically moves the target to UPLOADING. False when someone else already holds it or it is done. */
  claim(targetId: string): Promise<boolean>;
  progress(targetId: string, percent: number): Promise<void>;
  saveRemoteRef(targetId: string, ref: string | null): Promise<void>;
  saveTokens(accountId: string, tokens: { accessTokenEnc: string | null; refreshTokenEnc: string | null; expiresAt: Date | null; scopes: string[] }): Promise<void>;
  /** Records a login failure on the account so Home and /accounts ask the user to reconnect. */
  saveAuthError?(accountId: string, message: string, at: Date): Promise<void>;
  /** Clears a previously recorded login error on the account once a publish succeeds. */
  clearAuthError?(accountId: string): Promise<void>;
  markPublished(targetId: string, result: { externalId: string; url: string }): Promise<void>;
  markError(targetId: string, code: string, message: string): Promise<void>;
  /** Back to PENDING with a note explaining that a retry is coming. */
  markRetrying(targetId: string, code: string, message: string): Promise<void>;
}

export interface PublishDeps {
  store: PublishStore;
  getAdapter(platform: string): PlatformAdapter;
  encrypt(plain: string): string;
  decrypt(enc: string): string;
  fileExists?(path: string): Promise<boolean>;
  now?(): Date;
}

export type Outcome =
  | { type: "published"; postId: string }
  | { type: "skipped" }
  | { type: "failed" }
  /** delayMs set: wait that long (quota reset). Unset: let the queue's exponential backoff decide. */
  | { type: "retry"; message: string; delayMs?: number };

/** Hard ceiling on total attempts, counting quota waits, so a job can never loop forever. */
export const MAX_TOTAL_ATTEMPTS = 10;

const defaultFileExists = (p: string) => access(p).then(() => true, () => false);

export async function processTarget(
  targetId: string,
  deps: PublishDeps,
  opts: { isLastAttempt: boolean },
): Promise<Outcome> {
  const { store } = deps;
  const target = await store.load(targetId);
  if (!target || target.status === "PUBLISHED") return { type: "skipped" };

  if (!target.account) {
    await store.markError(targetId, "no_account", "The connected account was removed. Connect it again and retry.");
    return { type: "failed" };
  }
  const exists = await (deps.fileExists ?? defaultFileExists)(target.videoPath ?? "");
  if (!target.videoPath || !exists) {
    await store.markError(targetId, "video_missing", "The video file is no longer available on the server. Upload it again in a new post.");
    return { type: "failed" };
  }
  if (!(await store.claim(targetId))) return { type: "skipped" };

  const account = target.account;
  const tokens: TokenSet = {
    accessToken: account.accessTokenEnc ? deps.decrypt(account.accessTokenEnc) : null,
    refreshToken: account.refreshTokenEnc ? deps.decrypt(account.refreshTokenEnc) : null,
    expiresAt: account.expiresAt,
    scopes: account.scopes,
  };

  let lastReported = -1;
  try {
    const adapter = deps.getAdapter(target.platform);
    const now = deps.now?.() ?? new Date();
    const refreshMarginMs = adapter.refreshBeforeExpiryMs ?? 60_000;
    const needsRefresh =
      typeof adapter.refresh === "function" &&
      (!tokens.accessToken || !tokens.expiresAt || tokens.expiresAt.getTime() - now.getTime() <= refreshMarginMs);

    if (needsRefresh) {
      if (!tokens.refreshToken) {
        throw new PlatformError("reauth_required", "No refresh token stored. Reconnect the account.");
      }
      const refreshed = await adapter.refresh!(tokens.refreshToken);
      tokens.accessToken = refreshed.accessToken;
      // Platforms like TikTok rotate refresh tokens on every refresh and invalidate the old one.
      tokens.refreshToken = refreshed.refreshToken !== undefined ? refreshed.refreshToken : tokens.refreshToken;
      tokens.expiresAt = refreshed.expiresAt;
      if (refreshed.scopes?.length) tokens.scopes = refreshed.scopes;
      await store.saveTokens(account.id, {
        accessTokenEnc: deps.encrypt(tokens.accessToken),
        refreshTokenEnc: tokens.refreshToken ? deps.encrypt(tokens.refreshToken) : null,
        expiresAt: tokens.expiresAt,
        scopes: tokens.scopes,
      });
    }

    const result = await adapter.publish({
      tokens,
      videoPath: target.videoPath,
      videoMime: target.videoMime,
      fields: { ...target.fields, mimeType: target.videoMime ?? undefined },
      accountExternalId: account.externalId,
      remoteRef: target.remoteRef,
      onRemoteRef: (ref) => store.saveRemoteRef(targetId, ref),
      onProgress: (pct) => {
        // Write at most every 5% to keep the database quiet.
        if (pct === 100 || pct - lastReported >= 5) {
          lastReported = pct;
          void store.progress(targetId, pct).catch(() => undefined);
        }
      },
      onTokens: (t) =>
        store.saveTokens(account.id, {
          accessTokenEnc: t.accessToken ? deps.encrypt(t.accessToken) : null,
          refreshTokenEnc: t.refreshToken ? deps.encrypt(t.refreshToken) : null,
          expiresAt: t.expiresAt,
          scopes: t.scopes,
        }),
    });
    await store.markPublished(targetId, result);
    await store.clearAuthError?.(account.id);
    return { type: "published", postId: target.postId };
  } catch (err) {
    const e =
      err instanceof PlatformError
        ? err
        : new PlatformError("unexpected", `Unexpected error: ${(err as Error)?.message ?? String(err)}`.slice(0, 300), true);

    if (e.code === "reauth_required") {
      await store.saveAuthError?.(account.id, e.message, deps.now?.() ?? new Date());
    }

    const exhausted = target.attempts + 1 >= MAX_TOTAL_ATTEMPTS;
    if (!e.retryable || exhausted || (!e.retryAt && opts.isLastAttempt)) {
      await store.markError(targetId, e.code, e.message);
      return { type: "failed" };
    }
    const delayMs = e.retryAt ? Math.max(0, e.retryAt.getTime() - (deps.now?.() ?? new Date()).getTime()) : undefined;
    await store.markRetrying(targetId, e.code, e.message);
    return { type: "retry", message: e.message, delayMs };
  }
}
