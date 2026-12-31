import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { LIMITS, truncate } from "../adapt";
import {
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type RefreshedTokens,
  type RemoteStatus,
  type TokenSet,
} from "./types";

/**
 * TikTok Login Kit v2 + Content Posting API v2 adapter.
 * Docs checked on 2026-12-02: developers.tiktok.com
 *
 * OAuth v2 notes:
 * - Authorization uses `client_key` (not `client_id`) and comma-separated `scope`.
 * - Access tokens expire in 24h; refresh tokens rotate on every refresh (previous one is invalidated).
 *
 * Publishing uses direct chunked FILE_UPLOAD:
 * - Direct Post: POST /v2/post/publish/video/init/ -> PUT chunks -> POST /v2/post/publish/status/fetch/
 * - Inbox/Draft: POST /v2/post/publish/inbox/video/init/ -> PUT chunks -> POST /v2/post/publish/status/fetch/
 * - publish_id is saved via onRemoteRef right after init so retries resume polling instead of re-uploading.
 */
export interface TikTokEndpoints {
  /** Where the user signs in with TikTok (default: https://www.tiktok.com/v2/auth/authorize/). */
  auth: string;
  /** Open API v2 base URL (default: https://open.tiktokapis.com). */
  api: string;
}

export interface TikTokOptions {
  /** Pause between publish status checks (default: 5 s; respects 30 req/min). */
  pollIntervalMs?: number;
  /** Status checks per attempt (default: 36 = ~3 minutes). */
  maxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Preferred chunk size for FILE_UPLOAD (clamped to TikTok's 5 MB - 64 MB rules). */
  chunkBytes?: number;
}

export const TIKTOK_ENDPOINTS: TikTokEndpoints = {
  auth: "https://www.tiktok.com/v2/auth/authorize/",
  api: "https://open.tiktokapis.com",
};

export const TIKTOK_SCOPES = ["user.info.basic", "video.publish", "video.upload"];
export const TIKTOK_CALLBACK_PATH = "/api/oauth/tiktok/callback";

export const MIN_CHUNK_BYTES = 5 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
export const MAX_FINAL_CHUNK_BYTES = 128 * 1024 * 1024;
export const MAX_CHUNKS = 1000;
export const DEFAULT_CHUNK_BYTES = 10 * 1024 * 1024;

const ALLOWED_TIKTOK_MIMES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

export type TikTokPublishMode = "direct" | "inbox";

export interface TikTokChunkRange {
  start: number;
  end: number;
  size: number;
}

export interface TikTokChunkPlan {
  videoSize: number;
  chunkSize: number;
  totalChunkCount: number;
  ranges: TikTokChunkRange[];
}

export interface TikTokCreatorInfo {
  creatorAvatarUrl: string | null;
  creatorUsername: string | null;
  creatorNickname: string | null;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
}

export function tiktokPublishMode(env: NodeJS.ProcessEnv = process.env): TikTokPublishMode {
  return (env.TIKTOK_PUBLISH_MODE ?? "direct").toLowerCase() === "inbox" ? "inbox" : "direct";
}

/**
 * Computes TikTok FILE_UPLOAD chunk parameters and byte ranges.
 * Official rules:
 * - Single chunk (`totalChunkCount === 1`): allowed up to 64 MB (`MAX_CHUNK_BYTES`), and `chunkSize` MUST equal `videoSize`.
 * - Multi-chunk (`totalChunkCount >= 2`): `5 MB <= chunkSize <= 64 MB`, `totalChunkCount = Math.floor(videoSize / chunkSize)`
 *   (2..1000), and the last chunk absorbs trailing bytes up to 128 MB (`MAX_FINAL_CHUNK_BYTES`).
 * - Files > 64 MB must use at least 2 chunks.
 */
export function planTikTokChunks(videoSize: number, preferredChunkBytes = DEFAULT_CHUNK_BYTES): TikTokChunkPlan {
  if (!Number.isFinite(videoSize) || !Number.isInteger(videoSize) || videoSize <= 0) {
    throw new PlatformError("video_invalid", "The video file is empty or has an invalid size.");
  }

  const rawPreferred = Number.isFinite(preferredChunkBytes) ? preferredChunkBytes : DEFAULT_CHUNK_BYTES;
  const preferred = Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, Math.floor(rawPreferred)));

  // Single-chunk path: whenever the video fits in <= 64 MB and either is below 5 MB or cannot
  // form at least 2 chunks of `preferred`, send it in 1 chunk with chunkSize === videoSize.
  // TikTok rejects HTTP 400 ("The chunk size is invalid") if total_chunk_count === 1 with chunk_size !== video_size.
  if (videoSize <= MAX_CHUNK_BYTES && (videoSize < MIN_CHUNK_BYTES || videoSize < 2 * preferred)) {
    return {
      videoSize,
      chunkSize: videoSize,
      totalChunkCount: 1,
      ranges: [{ start: 0, end: videoSize - 1, size: videoSize }],
    };
  }

  // Multi-chunk path: for files > 64 MB, cap `preferred` at Math.floor(videoSize / 2) so
  // totalChunkCount = Math.floor(videoSize / chunkSize) is guaranteed to be >= 2.
  const effectivePreferred =
    videoSize > MAX_CHUNK_BYTES ? Math.min(preferred, Math.floor(videoSize / 2)) : preferred;

  // Ensure Math.floor(videoSize / chunkSize) <= MAX_CHUNKS (i.e. videoSize < (MAX_CHUNKS + 1) * chunkSize).
  const minNeededForChunkCap = Math.floor(videoSize / (MAX_CHUNKS + 1)) + 1;
  const chunkSize = Math.max(effectivePreferred, minNeededForChunkCap);
  if (chunkSize < MIN_CHUNK_BYTES || chunkSize > MAX_CHUNK_BYTES) {
    throw new PlatformError("video_invalid", "The video file exceeds TikTok's maximum chunked upload size.");
  }

  const totalChunkCount = Math.floor(videoSize / chunkSize);
  if (totalChunkCount < 2 || totalChunkCount > MAX_CHUNKS) {
    throw new PlatformError("video_invalid", "The video file cannot be split within TikTok's chunk limits.");
  }

  const ranges: TikTokChunkRange[] = [];
  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const end = i === totalChunkCount - 1 ? videoSize - 1 : start + chunkSize - 1;
    const size = end - start + 1;
    ranges.push({ start, end, size });
  }

  const last = ranges[ranges.length - 1]!;
  if (last.size > MAX_FINAL_CHUNK_BYTES) {
    throw new PlatformError("video_invalid", "The final TikTok upload chunk exceeds the 128 MB limit.");
  }

  return { videoSize, chunkSize, totalChunkCount, ranges };
}

function required(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) throw new PlatformError("not_configured", `${name} is missing in .env. ${hint}`);
  return value;
}

function config() {
  const clientKey = required("TIKTOK_CLIENT_KEY", "Set your TikTok app Client Key from developers.tiktok.com.");
  const clientSecret = required("TIKTOK_CLIENT_SECRET", "Set your TikTok app Client Secret from developers.tiktok.com.");
  const redirectUri =
    process.env.TIKTOK_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${TIKTOK_CALLBACK_PATH}`;
  return { clientKey, clientSecret, redirectUri };
}

interface TikTokOAuthBody {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_expires_in?: number;
  open_id?: string;
  scope?: string;
  token_type?: string;
  error?: string | { code?: string; message?: string; log_id?: string };
  error_description?: string;
  log_id?: string;
}

interface TikTokUserInfoBody {
  data?: {
    user?: {
      open_id?: string;
      display_name?: string;
      username?: string;
      avatar_url?: string;
    };
  };
  error?: { code?: string; message?: string; log_id?: string };
}

interface TikTokCreatorInfoBody {
  data?: {
    creator_avatar_url?: string;
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: unknown;
    comment_disabled?: boolean;
    duet_disabled?: boolean;
    stitch_disabled?: boolean;
    max_video_post_duration_sec?: number;
  };
  error?: { code?: string; message?: string; log_id?: string };
}

interface TikTokInitBody {
  data?: {
    publish_id?: string;
    upload_url?: string;
  };
  error?: { code?: string; message?: string; log_id?: string };
}

interface TikTokStatusBody {
  data?: {
    status?: string;
    fail_reason?: string;
    publicaly_available_post_id?: (string | number)[] | string | number;
  };
  error?: { code?: string; message?: string; log_id?: string };
}

const REAUTH_CODES = new Set([
  "invalid_grant",
  "access_token_invalid",
  "refresh_token_invalid",
  "token_revoked",
  "token_expired",
  "expired_token",
  "invalid_token",
  "revoked_token",
]);

function extractError(body: unknown): { code: string; message: string } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as TikTokOAuthBody;
  if (typeof b.error === "string" && b.error) {
    return { code: b.error, message: b.error_description ?? "" };
  }
  if (b.error && typeof b.error === "object" && b.error.code && b.error.code !== "ok") {
    return { code: b.error.code, message: b.error.message ?? "" };
  }
  return null;
}

/** Turns a TikTok OAuth or Open API v2 error body into a readable PlatformError. */
export function tiktokError(status: number, body: unknown): PlatformError {
  const err = extractError(body);
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  const detail = message ? ` (${message})` : code ? ` (${code})` : "";

  if (code === "unaudited_client_can_only_post_to_private_accounts") {
    return new PlatformError(
      "unaudited_client",
      "This TikTok app has not passed TikTok's audit yet, so Direct Post can only publish as SELF_ONLY to a private account (or switch to Inbox mode).",
    );
  }
  if (code === "spam_risk_too_many_pending_share") {
    return new PlatformError(
      "tiktok_inbox_limit",
      "TikTok's Inbox limit was reached (at most 5 pending drafts per 24 hours). Finish or delete drafts in the TikTok app and try again.",
    );
  }
  if (code === "spam_risk_too_many_posts") {
    return new PlatformError(
      "tiktok_daily_limit",
      "This TikTok account reached TikTok's daily posting limit. Try again later.",
    );
  }
  if (status === 401 || REAUTH_CODES.has(code)) {
    return new PlatformError("reauth_required", `TikTok rejected the stored login${detail}. Reconnect the account.`);
  }
  if (status === 429 || code === "rate_limit_exceeded") {
    return new PlatformError("rate_limit_exceeded", `TikTok rate limit reached (HTTP ${status})${detail}.`, true);
  }
  if (status >= 500 || code === "internal_error") {
    return new PlatformError("tiktok_unavailable", `TikTok is temporarily unavailable (HTTP ${status})${detail}.`, true);
  }
  if (code === "invalid_client") {
    return new PlatformError("not_configured", `TikTok rejected the app credentials${detail}. Check TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET.`);
  }
  return new PlatformError("tiktok_error", `TikTok refused the request (HTTP ${status})${detail}.`);
}

function parseScopes(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parsePublicPostId(raw: (string | number)[] | string | number | undefined): string | null {
  if (Array.isArray(raw)) {
    const first = raw.find((v) => v !== null && v !== undefined && String(v).trim() !== "");
    return first !== undefined ? String(first) : null;
  }
  if (raw !== null && raw !== undefined && String(raw).trim() !== "") return String(raw);
  return null;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createTikTokAdapter(endpoints: TikTokEndpoints = TIKTOK_ENDPOINTS, options: TikTokOptions = {}) {
  const apiBase = endpoints.api.replace(/\/$/, "");
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  const maxPolls = options.maxPolls ?? 36;
  const sleep = options.sleep ?? realSleep;
  const preferredChunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;

  async function tokenRequest(params: Record<string, string>): Promise<TikTokOAuthBody> {
    let res: Response;
    try {
      res = await fetch(`${apiBase}/v2/oauth/token/`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params),
      });
    } catch (e) {
      throw new PlatformError("network", `Could not reach TikTok: ${(e as Error).message}`, true);
    }
    const json = (await res.json().catch(() => ({}))) as TikTokOAuthBody;
    if (!res.ok || extractError(json)) {
      throw tiktokError(res.status, json);
    }
    return json;
  }

  async function apiPost<T>(path: string, accessToken: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${apiBase}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new PlatformError("network", `Could not reach TikTok: ${(e as Error).message}`, true);
    }
    const json = (await res.json().catch(() => ({}))) as T;
    if (!res.ok || extractError(json)) {
      throw tiktokError(res.status, json);
    }
    return json;
  }

  async function fetchDisplayName(accessToken: string, openId: string): Promise<string> {
    try {
      const res = await fetch(`${apiBase}/v2/user/info/?fields=open_id,display_name,username,avatar_url`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return openId;
      const json = (await res.json().catch(() => ({}))) as TikTokUserInfoBody;
      if (extractError(json)) return openId;
      const user = json.data?.user;
      return user?.username || user?.display_name || openId;
    } catch {
      return openId;
    }
  }

  async function creatorInfo(accessToken: string): Promise<TikTokCreatorInfo> {
    if (!accessToken) {
      throw new PlatformError("reauth_required", "No TikTok login is stored for this account. Reconnect it.");
    }
    const json = await apiPost<TikTokCreatorInfoBody>("/v2/post/publish/creator_info/query/", accessToken, {});
    const d = json.data;
    return {
      creatorAvatarUrl: d?.creator_avatar_url ?? null,
      creatorUsername: d?.creator_username ?? null,
      creatorNickname: d?.creator_nickname ?? null,
      privacyLevelOptions: Array.isArray(d?.privacy_level_options)
        ? d.privacy_level_options.filter((v): v is string => typeof v === "string")
        : [],
      commentDisabled: Boolean(d?.comment_disabled),
      duetDisabled: Boolean(d?.duet_disabled),
      stitchDisabled: Boolean(d?.stitch_disabled),
      maxVideoPostDurationSec: typeof d?.max_video_post_duration_sec === "number" ? d.max_video_post_duration_sec : null,
    };
  }

  async function refresh(refreshToken: string): Promise<RefreshedTokens> {
    if (!refreshToken) {
      throw new PlatformError("reauth_required", "No refresh token stored for TikTok. Reconnect the account.");
    }
    const { clientKey, clientSecret } = config();
    const body = await tokenRequest({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    if (!body.access_token) {
      throw new PlatformError("oauth_failed", "TikTok did not return an access token when refreshing.");
    }
    const scopes = parseScopes(body.scope);
    return {
      accessToken: body.access_token,
      expiresAt: body.expires_in && body.expires_in > 0 ? new Date(Date.now() + body.expires_in * 1000) : null,
      refreshToken: body.refresh_token ?? refreshToken,
      refreshExpiresAt:
        body.refresh_expires_in && body.refresh_expires_in > 0 ? new Date(Date.now() + body.refresh_expires_in * 1000) : null,
      ...(scopes.length ? { scopes } : {}),
    };
  }

  async function revoke(token: string): Promise<void> {
    if (!token) return;
    const { clientKey, clientSecret } = config();
    // Best effort: local account removal succeeds even if TikTok is unreachable.
    await fetch(`${apiBase}/v2/oauth/revoke/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        token,
      }),
    }).catch(() => undefined);
  }

  function validateUploadUrl(rawUrl: string): string {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new PlatformError("tiktok_error", "TikTok returned an invalid upload URL.");
    }
    const apiOrigin = new URL(apiBase).origin;
    if (parsed.protocol !== "https:" && parsed.origin !== apiOrigin) {
      throw new PlatformError("tiktok_error", "TikTok returned a non-HTTPS upload URL.");
    }
    return parsed.toString();
  }

  async function fetchPublishStatus(publishId: string, accessToken: string) {
    const json = await apiPost<TikTokStatusBody>("/v2/post/publish/status/fetch/", accessToken, {
      publish_id: publishId,
    });
    return {
      status: json.data?.status ?? "UNKNOWN",
      failReason: json.data?.fail_reason ?? "",
      publicPostId: parsePublicPostId(json.data?.publicaly_available_post_id),
    };
  }

  function resultForComplete(publishId: string, publicPostId: string | null, fields: PublishInput["fields"]): PublishResult {
    const externalId = publicPostId ?? publishId;
    const rawUsername = typeof fields.creatorUsername === "string" ? fields.creatorUsername.replace(/^@/, "").trim() : "";
    const url = publicPostId && rawUsername ? `https://www.tiktok.com/@${rawUsername}/video/${publicPostId}` : "https://www.tiktok.com/";
    return { externalId, url };
  }

  async function uploadChunks(
    uploadUrl: string,
    videoPath: string,
    contentType: string,
    plan: TikTokChunkPlan,
    onProgress: (percent: number) => void,
  ): Promise<void> {
    for (const range of plan.ranges) {
      const stream = createReadStream(videoPath, { start: range.start, end: range.end });
      let res: Response;
      try {
        // Presigned upload_url must NEVER receive the Bearer Authorization header.
        res = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            "content-type": contentType,
            "content-length": String(range.size),
            "content-range": `bytes ${range.start}-${range.end}/${plan.videoSize}`,
          },
          body: Readable.toWeb(stream) as ReadableStream,
          duplex: "half",
        } as RequestInit);
      } catch (e) {
        stream.destroy();
        throw new PlatformError("upload_interrupted", `The upload to TikTok was interrupted (${(e as Error)?.message ?? "network error"}).`, true);
      }
      if (res.status !== 200 && res.status !== 201 && res.status !== 206) {
        const retryable = res.status === 429 || res.status >= 500;
        const text = await res.text().catch(() => "");
        const detail = text ? `: ${text.slice(0, 200)}` : "";
        throw new PlatformError("tiktok_upload_failed", `TikTok did not accept the video chunk (HTTP ${res.status})${detail}.`, retryable);
      }
      onProgress(Math.min(75, Math.round(((range.end + 1) / plan.videoSize) * 75)));
    }
  }

  async function pollUntilDone(
    publishId: string,
    accessToken: string,
    fields: PublishInput["fields"],
    onProgress: (percent: number) => void,
  ): Promise<PublishResult> {
    for (let i = 0; i < maxPolls; i++) {
      const s = await fetchPublishStatus(publishId, accessToken);
      if (s.status === "PUBLISH_COMPLETE") {
        onProgress(100);
        return resultForComplete(publishId, s.publicPostId, fields);
      }
      if (s.status === "SEND_TO_USER_INBOX") {
        onProgress(100);
        return { externalId: publishId, url: "https://www.tiktok.com/" };
      }
      if (s.status === "FAILED") {
        throw new PlatformError(
          "tiktok_processing_failed",
          `TikTok could not publish the video${s.failReason ? `: ${s.failReason}` : ""}.`,
        );
      }
      onProgress(75 + Math.round(((i + 1) / maxPolls) * 20));
      if (i < maxPolls - 1) await sleep(pollIntervalMs);
    }
    throw new PlatformError("processing_timeout", "TikTok is still processing the video. Fanout will check again shortly.", true);
  }

  async function publish(input: PublishInput): Promise<PublishResult> {
    const token = input.tokens.accessToken;
    if (!token) throw new PlatformError("reauth_required", "No TikTok login is stored for this account. Reconnect it.");
    const progress = input.onProgress ?? (() => undefined);

    let publishId = input.remoteRef ?? null;
    let needUpload = true;

    if (publishId) {
      const s = await fetchPublishStatus(publishId, token);
      if (s.status === "PUBLISH_COMPLETE") {
        progress(100);
        return resultForComplete(publishId, s.publicPostId, input.fields);
      }
      if (s.status === "SEND_TO_USER_INBOX") {
        progress(100);
        return { externalId: publishId, url: "https://www.tiktok.com/" };
      }
      if (s.status === "PROCESSING_UPLOAD" || s.status === "PROCESSING_DOWNLOAD") {
        needUpload = false;
      } else if (s.status === "FAILED") {
        publishId = null;
        await input.onRemoteRef?.(null);
      }
    }

    if (needUpload) {
      const mode: TikTokPublishMode =
        input.fields.mode === "inbox"
          ? "inbox"
          : input.fields.mode === "direct"
            ? "direct"
            : tiktokPublishMode();

      const privacyLevel = typeof input.fields.privacyLevel === "string" ? input.fields.privacyLevel.trim() : "";
      if (mode === "direct" && !privacyLevel) {
        throw new PlatformError("tiktok_privacy_required", "Select a TikTok privacy level before publishing.");
      }

      const { size } = await stat(input.videoPath).catch(() => {
        throw new PlatformError("video_missing", "The video file is no longer available on the server.");
      });
      const plan = planTikTokChunks(size, preferredChunkBytes);
      const source_info = {
        source: "FILE_UPLOAD" as const,
        video_size: plan.videoSize,
        chunk_size: plan.chunkSize,
        total_chunk_count: plan.totalChunkCount,
      };

      const rawCaption =
        typeof input.fields.caption === "string"
          ? input.fields.caption
          : typeof input.fields.title === "string"
            ? input.fields.title
            : "";

      const initRes =
        mode === "direct"
          ? await apiPost<TikTokInitBody>("/v2/post/publish/video/init/", token, {
              post_info: {
                title: truncate(rawCaption, LIMITS.tiktok.caption),
                privacy_level: privacyLevel,
                disable_comment: input.fields.disableComment !== undefined ? Boolean(input.fields.disableComment) : true,
                disable_duet: input.fields.disableDuet !== undefined ? Boolean(input.fields.disableDuet) : true,
                disable_stitch: input.fields.disableStitch !== undefined ? Boolean(input.fields.disableStitch) : true,
                brand_organic_toggle: Boolean(input.fields.brandOrganicToggle),
                brand_content_toggle: Boolean(input.fields.brandContentToggle),
              },
              source_info,
            })
          : await apiPost<TikTokInitBody>("/v2/post/publish/inbox/video/init/", token, { source_info });

      const returnedId = initRes.data?.publish_id;
      const returnedUploadUrl = initRes.data?.upload_url;
      if (!returnedId || !returnedUploadUrl) {
        throw new PlatformError("tiktok_error", "TikTok did not return a publish_id and upload_url.");
      }

      const uploadUrl = validateUploadUrl(returnedUploadUrl);
      publishId = returnedId;
      await input.onRemoteRef?.(publishId);

      const rawMime = input.videoMime ?? (typeof input.fields.mimeType === "string" ? input.fields.mimeType : undefined);
      const contentType = rawMime && ALLOWED_TIKTOK_MIMES.has(rawMime) ? rawMime : "video/mp4";
      await uploadChunks(uploadUrl, input.videoPath, contentType, plan, progress);
    }

    progress(75);
    return pollUntilDone(publishId!, token, input.fields, progress);
  }

  async function status(tokens: TokenSet, externalId: string): Promise<RemoteStatus> {
    if (!tokens.accessToken) return "unknown";
    try {
      const s = await fetchPublishStatus(externalId, tokens.accessToken);
      if (s.status === "PUBLISH_COMPLETE" || s.status === "SEND_TO_USER_INBOX") return "published";
      if (s.status === "PROCESSING_UPLOAD" || s.status === "PROCESSING_DOWNLOAD") return "processing";
      if (s.status === "FAILED") return "failed";
      return "unknown";
    } catch {
      return "unknown";
    }
  }

  const adapter: PlatformAdapter & {
    refresh: typeof refresh;
    revoke: typeof revoke;
    creatorInfo: typeof creatorInfo;
  } = {
    platform: "TIKTOK",

    getAuthUrl(state: string): string {
      const { clientKey, redirectUri } = config();
      const params = new URLSearchParams({
        client_key: clientKey,
        response_type: "code",
        scope: TIKTOK_SCOPES.join(","),
        redirect_uri: redirectUri,
        state,
      });
      return `${endpoints.auth}?${params}`;
    },

    async connect(code: string): Promise<ConnectedAccount> {
      const { clientKey, clientSecret, redirectUri } = config();
      const body = await tokenRequest({
        client_key: clientKey,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      });
      if (!body.access_token || !body.open_id) {
        throw new PlatformError("oauth_failed", "TikTok did not return an access token and user ID.");
      }
      const scopes = parseScopes(body.scope);
      const displayName = await fetchDisplayName(body.access_token, body.open_id);
      return {
        externalId: body.open_id,
        displayName,
        accessToken: body.access_token,
        refreshToken: body.refresh_token ?? null,
        expiresAt: body.expires_in && body.expires_in > 0 ? new Date(Date.now() + body.expires_in * 1000) : null,
        scopes: scopes.length ? scopes : TIKTOK_SCOPES,
      };
    },

    refresh,
    revoke,
    creatorInfo,
    publish,
    status,
  };

  return adapter;
}

export const tiktokAdapter = createTikTokAdapter();
