import { open, stat } from "node:fs/promises";
import {
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishFields,
  type PublishInput,
  type PublishResult,
  type RefreshedTokens,
  type RemoteStatus,
  type TokenSet,
} from "./types";
import { nextPacificMidnight } from "../quota";

export interface YouTubeEndpoints {
  auth: string;
  token: string;
  revoke: string;
  api: string; // https://www.googleapis.com/youtube/v3
  upload: string; // https://www.googleapis.com/upload/youtube/v3/videos
}

export const GOOGLE_ENDPOINTS: YouTubeEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  api: "https://www.googleapis.com/youtube/v3",
  upload: "https://www.googleapis.com/upload/youtube/v3/videos",
};

/** upload = videos.insert; readonly = channels.list (to show which channel is connected). */
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

export const YOUTUBE_CALLBACK_PATH = "/api/oauth/youtube/callback";

/** Resumable upload chunks must be a multiple of 256 KB (last chunk excepted). */
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_CHUNK_RETRIES = 6;

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

function config() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PlatformError("not_configured", "Google credentials are missing. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.");
  }
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${YOUTUBE_CALLBACK_PATH}`;
  return { clientId, clientSecret, redirectUri };
}

function toTokenSet(t: TokenResponse, fallbackRefresh: string | null = null): TokenSet {
  return {
    accessToken: t.access_token ?? null,
    refreshToken: t.refresh_token ?? fallbackRefresh,
    expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null,
    scopes: t.scope ? t.scope.split(" ") : [],
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Turns a Google API error body into a PlatformError with a readable message. */
export function youtubeError(status: number, body: unknown, now = new Date()): PlatformError {
  const err = (body as { error?: { message?: string; errors?: { reason?: string }[] } } | null)?.error;
  const reason = err?.errors?.[0]?.reason ?? "";
  const detail = err?.message ? ` (${err.message})` : "";

  if (["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"].includes(reason)) {
    const retryAt = nextPacificMidnight(now);
    return new PlatformError(
      "quota_exceeded",
      "YouTube's daily API quota is used up. Fanout will retry automatically after the reset (midnight Pacific Time).",
      true,
      retryAt,
    );
  }
  if (reason === "uploadLimitExceeded") {
    return new PlatformError("upload_limit", "This channel reached YouTube's upload limit. Try again later (it usually resets within 24 hours).");
  }
  if (reason === "forbiddenPrivacySetting") {
    return new PlatformError("privacy_forbidden", "YouTube does not allow this visibility for this channel or video. Pick another visibility and retry.");
  }
  if (["invalidTitle", "invalidDescription", "invalidTags", "invalidCategoryId"].includes(reason)) {
    return new PlatformError("invalid_metadata", `YouTube rejected the title, description or tags${detail}. Edit them and retry.`);
  }
  if (status === 401) {
    return new PlatformError("reauth_required", "YouTube rejected the stored login. Reconnect the account.");
  }
  if (status === 403) {
    return new PlatformError("forbidden", `YouTube refused the request${detail}. Check the account permissions.`);
  }
  if (status === 404 || status === 410) {
    return new PlatformError("session_expired", "The upload session expired. Starting over.", true);
  }
  if (status === 429 || status >= 500) {
    return new PlatformError("youtube_unavailable", `YouTube is temporarily unavailable (HTTP ${status}).`, true);
  }
  return new PlatformError("youtube_error", `YouTube rejected the upload (HTTP ${status})${detail}.`);
}

export function createYouTubeAdapter(endpoints: YouTubeEndpoints = GOOGLE_ENDPOINTS) {
  async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
    const res = await fetch(endpoints.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
    const json = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok || json.error) {
      if (json.error === "invalid_grant") {
        throw new PlatformError(
          "reauth_required",
          "Google rejected the stored login (revoked or expired). Reconnect the YouTube account.",
        );
      }
      throw new PlatformError("oauth_failed", `Google login failed: ${json.error_description ?? json.error ?? res.status}`, res.status >= 500);
    }
    return json;
  }

  /** Returns a valid access token, refreshing it when it is about to expire. */
  async function refreshTokens(tokens: TokenSet): Promise<TokenSet> {
    const stillValid = tokens.accessToken && tokens.expiresAt && tokens.expiresAt.getTime() - Date.now() > 60_000;
    if (stillValid) return tokens;
    if (!tokens.refreshToken) {
      throw new PlatformError("reauth_required", "No refresh token stored. Reconnect the YouTube account.");
    }
    const { clientId, clientSecret } = config();
    const res = await tokenRequest({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: tokens.refreshToken,
      grant_type: "refresh_token",
    });
    const next = toTokenSet(res, tokens.refreshToken);
    if (!next.scopes.length) next.scopes = tokens.scopes;
    return next;
  }

  async function revoke(token: string): Promise<void> {
    // Best effort: the local account is removed even if Google is unreachable.
    await fetch(endpoints.revoke, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined);
  }

  function metadata(fields: PublishFields) {
    return {
      snippet: {
        title: fields.title ?? "",
        description: fields.description ?? "",
        tags: fields.tags ?? [],
        categoryId: typeof fields.categoryId === "string" ? fields.categoryId : "22",
      },
      status: {
        // Always explicit: when omitted YouTube defaults to public.
        privacyStatus: fields.privacy ?? "private",
        selfDeclaredMadeForKids: false,
      },
    };
  }

  async function startSession(accessToken: string, fields: PublishFields, size: number, mime: string): Promise<string> {
    const res = await fetch(`${endpoints.upload}?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-length": String(size),
        "x-upload-content-type": mime,
      },
      body: JSON.stringify(metadata(fields)),
    }).catch((e) => {
      throw new PlatformError("network", `Could not reach YouTube: ${(e as Error).message}`, true);
    });
    if (!res.ok) throw youtubeError(res.status, await res.json().catch(() => null));
    const location = res.headers.get("location");
    if (!location) throw new PlatformError("youtube_error", "YouTube did not return an upload session URL.", true);
    return location;
  }

  /** Asks YouTube how many bytes it already has (an empty PUT with a "bytes star-slash-total" range). */
  async function queryOffset(session: string, total: number): Promise<number> {
    const res = await fetch(session, { method: "PUT", headers: { "content-range": `bytes */${total}`, "content-length": "0" } });
    if (res.status === 200 || res.status === 201) return total;
    if (res.status !== 308) throw youtubeError(res.status, await res.json().catch(() => null));
    const range = res.headers.get("range"); // "bytes=0-999999"
    const m = /bytes=0-(\d+)/.exec(range ?? "");
    return m ? Number(m[1]) + 1 : 0;
  }

  async function publish(input: PublishInput): Promise<PublishResult> {
    const mime = typeof input.fields.mimeType === "string" ? input.fields.mimeType : "video/*";
    const { size } = await stat(input.videoPath).catch(() => {
      throw new PlatformError("video_missing", "The video file is no longer available on the server.");
    });
    if (size === 0) throw new PlatformError("video_empty", "The video file is empty.");

    let tokens = await refreshTokens(input.tokens);
    if (tokens !== input.tokens) await input.onTokens?.(tokens);
    const accessToken = () => tokens.accessToken as string;

    const session = await startSession(accessToken(), input.fields, size, mime);
    const file = await open(input.videoPath, "r");
    try {
      let offset = 0;
      let failures = 0;
      const buffer = Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES, size));

      while (offset < size) {
        const length = Math.min(UPLOAD_CHUNK_BYTES, size - offset);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        const end = offset + bytesRead - 1;

        let res: Response;
        try {
          res = await fetch(session, {
            method: "PUT",
            headers: { "content-range": `bytes ${offset}-${end}/${size}`, "content-type": mime },
            body: buffer.subarray(0, bytesRead),
          });
        } catch {
          res = new Response(null, { status: 599 }); // network failure: treated as resumable
        }

        if (res.status === 200 || res.status === 201) {
          const video = (await res.json().catch(() => null)) as { id?: string } | null;
          if (!video?.id) throw new PlatformError("youtube_error", "YouTube accepted the upload but returned no video id.", true);
          input.onProgress?.(100);
          return { externalId: video.id, url: `https://www.youtube.com/watch?v=${video.id}` };
        }

        if (res.status === 308) {
          const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "");
          offset = m ? Number(m[1]) + 1 : offset + bytesRead;
          failures = 0;
          input.onProgress?.(Math.min(99, Math.floor((offset / size) * 100)));
          continue;
        }

        const resumable = res.status === 599 || [500, 502, 503, 504].includes(res.status);
        if (!resumable) throw youtubeError(res.status, await res.json().catch(() => null));

        if (++failures > MAX_CHUNK_RETRIES) {
          throw new PlatformError("network", "The connection to YouTube kept failing during the upload.", true);
        }
        await sleep(Math.min(30_000, 500 * 2 ** failures)); // exponential backoff
        offset = await queryOffset(session, size).catch(() => offset);
        if (offset >= size) break;
      }
      throw new PlatformError("youtube_error", "The upload ended without a confirmation from YouTube.", true);
    } finally {
      await file.close();
    }
  }

  const adapter: PlatformAdapter = {
    platform: "YOUTUBE",

    getAuthUrl(state: string): string {
      const { clientId, redirectUri } = config();
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: YOUTUBE_SCOPES.join(" "),
        // offline + consent: guarantees a refresh token even when reconnecting.
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
      });
      return `${endpoints.auth}?${params}`;
    },

    async connect(code: string): Promise<ConnectedAccount> {
      const { clientId, clientSecret, redirectUri } = config();
      const res = await tokenRequest({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      });
      const tokens = toTokenSet(res);

      const missing = YOUTUBE_SCOPES.filter((s) => !tokens.scopes.includes(s));
      if (missing.length) {
        throw new PlatformError("scope_denied", "Permissions were not fully granted. Reconnect and accept every permission.");
      }

      // 1 quota unit: which channel did the user connect?
      const chRes = await fetch(`${endpoints.api}/channels?part=snippet&mine=true`, {
        headers: { authorization: `Bearer ${tokens.accessToken}` },
      });
      const ch = (await chRes.json().catch(() => ({}))) as {
        items?: { id: string; snippet?: { title?: string } }[];
        error?: { message?: string };
      };
      const channel = ch.items?.[0];
      if (!chRes.ok || !channel) {
        throw new PlatformError(
          "no_channel",
          ch.error?.message ?? "This Google account has no YouTube channel. Create one at youtube.com and try again.",
        );
      }
      return { ...tokens, externalId: channel.id, displayName: channel.snippet?.title ?? channel.id };
    },

    async refresh(refreshToken: string): Promise<RefreshedTokens> {
      const next = await refreshTokens({ accessToken: null, refreshToken, expiresAt: null, scopes: [] });
      if (!next.accessToken) {
        throw new PlatformError("oauth_failed", "Google did not return an access token when refreshing.");
      }
      return {
        accessToken: next.accessToken,
        expiresAt: next.expiresAt,
        refreshToken: next.refreshToken,
        ...(next.scopes.length ? { scopes: next.scopes } : {}),
      };
    },

    revoke,

    publish,

    async status(tokens: TokenSet, externalId: string): Promise<RemoteStatus> {
      const fresh = await refreshTokens(tokens);
      const res = await fetch(`${endpoints.api}/videos?part=status&id=${encodeURIComponent(externalId)}`, {
        headers: { authorization: `Bearer ${fresh.accessToken}` },
      });
      if (!res.ok) return "unknown";
      const json = (await res.json().catch(() => null)) as { items?: { status?: { uploadStatus?: string } }[] } | null;
      const s = json?.items?.[0]?.status?.uploadStatus;
      if (!s) return "unknown";
      if (s === "processed") return "published";
      if (s === "uploaded") return "processing";
      return "failed"; // failed | rejected | deleted
    },
  };

  return { adapter, refreshTokens, revoke };
}

const defaultYouTube = createYouTubeAdapter();
export const youtubeAdapter = defaultYouTube.adapter;
export const refreshYouTubeTokens = defaultYouTube.refreshTokens;
export const revokeYouTubeToken = defaultYouTube.revoke;
