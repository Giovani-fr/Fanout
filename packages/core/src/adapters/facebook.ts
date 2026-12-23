import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { LIMITS, truncate } from "../adapt";
import { DEFAULT_RUPLOAD_MAX_MB, type InstagramMediaUrls } from "./instagram";
import {
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type RemoteStatus,
} from "./types";

/**
 * Facebook Page Video & Reels API (graph.facebook.com / graph-video.facebook.com / rupload.facebook.com).
 * Docs read on 2026-12-05: developers.facebook.com (Facebook Reels Publishing API & Page Video API).
 *
 * OAuth reuses META_APP_ID / META_APP_SECRET:
 *   - Uses FACEBOOK_CONFIG_ID (Facebook Login for Business) when configured; otherwise requests
 *     scope=pages_show_list,pages_read_engagement,pages_manage_posts.
 *   - Exchanges code at GET /{version}/oauth/access_token. If the returned user token expires in < 30 days,
 *     exchanges it (best-effort) via grant_type=fb_exchange_token so Page Access Tokens never expire.
 *   - Lists Pages at GET /{version}/me/accounts?fields=id,name,tasks,access_token (fallback to
 *     /me/assigned_pages for SUAT). Stores each Page with its own Page Access Token and expiresAt: null.
 *
 * Publishing supports two formats:
 *   1. Reel (format: "reel", default — 3s to 90s, 30 Reels/24h):
 *      - POST graph /{version}/{page_id}/video_reels (upload_phase=start) -> { video_id, upload_url }
 *      - POST upload_url (validated against rupload origin) with Authorization: OAuth <page_token>:
 *        * binary stream (offset: 0, file_size, application/octet-stream) by default (FACEBOOK_UPLOAD_MODE=rupload)
 *        * file_url header (temporary apps/media link) when explicitly enabled (mode=url, or mode=auto with file > ruploadMaxMb and mediaUrls)
 *      - POST graph /{version}/{page_id}/video_reels (upload_phase=finish, video_id, video_state=PUBLISHED, description, title?)
 *      - GET graph /{version}/{video_id}?fields=status,permalink_url (best-effort permalink)
 *   2. Page Video (format: "video" — for videos > 90s):
 *      - Requires mediaUrls (MEDIA_PUBLIC_URL / apps/media).
 *      - POST graph-video /{version}/{page_id}/videos (file_url, title?, description?) -> { id }
 *      - Brief status check at GET graph /{version}/{video_id}?fields=status,permalink_url and revoke grant.
 */
export interface FacebookEndpoints {
  auth: string;
  graph: string;
  graphVideo: string;
  rupload: string;
}

export type FacebookUploadMode = "auto" | "url" | "rupload";
export type FacebookVideoFormat = "reel" | "video";

export interface FacebookOptions {
  /** Pause between status checks (used for Page Video polling; default 10_000 ms). */
  pollIntervalMs?: number;
  /** Maximum status checks per attempt (default 10). */
  maxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Provider of temporary HTTPS links served by apps/media. */
  mediaUrls?: InstagramMediaUrls;
  /** Override FACEBOOK_UPLOAD_MODE ("rupload" | "auto" | "url"; default "rupload"). */
  uploadMode?: FacebookUploadMode;
  /** Override FACEBOOK_RUPLOAD_MAX_MB (default 15 MB). */
  ruploadMaxMb?: number;
}

export const FACEBOOK_ENDPOINTS: FacebookEndpoints = {
  auth: "https://www.facebook.com/dialog/oauth",
  graph: "https://graph.facebook.com",
  graphVideo: "https://graph-video.facebook.com",
  rupload: "https://rupload.facebook.com",
};

export const FACEBOOK_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"];
export const FACEBOOK_CALLBACK_PATH = "/api/oauth/facebook/callback";
export const DEFAULT_FACEBOOK_RUPLOAD_MAX_MB = DEFAULT_RUPLOAD_MAX_MB;

const DEFAULT_API_VERSION = "v27.0";
const SHORT_TOKEN_THRESHOLD_SECONDS = 30 * 86_400;

export function facebookUploadMode(env: NodeJS.ProcessEnv = process.env): FacebookUploadMode {
  const raw = (env.FACEBOOK_UPLOAD_MODE ?? "rupload").trim().toLowerCase();
  if (raw === "url" || raw === "rupload" || raw === "auto") return raw;
  return "rupload";
}

export function facebookRuploadMaxMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.FACEBOOK_RUPLOAD_MAX_MB ?? env.INSTAGRAM_RUPLOAD_MAX_MB);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FACEBOOK_RUPLOAD_MAX_MB;
}

function required(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) throw new PlatformError("not_configured", `${name} is missing in .env. ${hint}`);
  return value;
}

function config() {
  const redirectUri =
    process.env.FACEBOOK_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${FACEBOOK_CALLBACK_PATH}`;
  return {
    redirectUri,
    version: process.env.FACEBOOK_API_VERSION || process.env.INSTAGRAM_API_VERSION || DEFAULT_API_VERSION,
    configId: process.env.FACEBOOK_CONFIG_ID?.trim() || null,
    metaAppId: () => required("META_APP_ID", "Use the Meta app ID (App Dashboard > App settings > Basic)."),
    metaAppSecret: () => required("META_APP_SECRET", "Use the Meta app secret (App Dashboard > App settings > Basic)."),
  };
}

interface PageEntry {
  id?: string | number;
  name?: string;
  tasks?: string[];
  access_token?: string;
}

interface VideoStatusPhase {
  status?: string;
  bytes_transferred?: number;
  publish_status?: string;
  errors?: { message?: string }[];
}

interface VideoStatusBody {
  video_status?: string;
  uploading_phase?: VideoStatusPhase;
  processing_phase?: VideoStatusPhase;
  publishing_phase?: VideoStatusPhase;
}

interface GraphErrorObject {
  message?: string;
  code?: number;
  type?: string;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
}

interface GraphBody {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  id?: string | number;
  name?: string;
  video_id?: string | number;
  upload_url?: string;
  success?: boolean;
  message?: string;
  permalink_url?: string;
  status?: VideoStatusBody | string;
  data?: PageEntry[];
  debug_info?: { retriable?: boolean; type?: string; message?: string };
  error?: GraphErrorObject;
}

/** Strips temporary media tokens and sensitive query params if Meta echoes a URL in an error message. */
function sanitizeFacebookText(text: string): string {
  return text
    .replace(/\/media\/[A-Za-z0-9_-]{16,}(?:\.(?:mp4|mov))?/g, "/media/<redacted>")
    .replace(/(access_token|client_secret|fb_exchange_token)=[^&\s)]+/gi, "$1=<redacted>");
}

function formatFacebookErrorDetail(err: GraphErrorObject | undefined): string {
  if (!err) return "";
  const parts: string[] = [];
  if (err.code !== undefined) {
    parts.push(err.error_subcode !== undefined ? `code ${err.code}, subcode ${err.error_subcode}` : `code ${err.code}`);
  } else if (err.error_subcode !== undefined) {
    parts.push(`subcode ${err.error_subcode}`);
  }
  const userTitle = err.error_user_title?.trim();
  const userMsg = err.error_user_msg?.trim();
  const raw = err.message?.trim();
  if (userTitle && userMsg) {
    parts.push(`${userTitle}: ${userMsg}`);
  } else if (userMsg) {
    parts.push(userMsg);
  } else if (userTitle) {
    parts.push(userTitle);
  }
  if (raw && raw !== userMsg) {
    parts.push(raw);
  }
  return parts.length ? ` (${sanitizeFacebookText(parts.join(" — "))})` : "";
}

/** Turns a failed Meta Graph API response into a readable, sanitized PlatformError. */
export function facebookError(status: number, body: unknown): PlatformError {
  const b = (body ?? {}) as GraphBody;
  const err = b.error;
  const raw = err?.message ?? "";
  const detail = formatFacebookErrorDetail(err);

  if (/authorization code (has been used|has expired)|verification code/i.test(raw)) {
    return new PlatformError("code_used", "The Facebook login expired or was already used. Start the connection again.");
  }
  // Meta uses type="OAuthException" for parameter errors (e.g. code 100); only HTTP 401 or code 190 means invalid login.
  if (status === 401 || err?.code === 190) {
    return new PlatformError("reauth_required", `Facebook rejected the stored login${detail}. Reconnect the Page.`);
  }
  if (status === 429 || status >= 500) {
    return new PlatformError("facebook_unavailable", `Facebook is temporarily unavailable (HTTP ${status})${detail}.`, true);
  }
  return new PlatformError("facebook_error", `Facebook refused the request (HTTP ${status})${detail}.`);
}

function resolvePermalink(permalinkUrl?: string): string {
  const raw = permalinkUrl?.trim();
  if (!raw) return "https://www.facebook.com/";
  if (/^https?:\/\//i.test(raw)) return raw;
  return raw.startsWith("/") ? `https://www.facebook.com${raw}` : `https://www.facebook.com/${raw}`;
}

interface ParsedVideoState {
  videoStatus: string;
  uploadStatus: string;
  processingStatus: string;
  publishingStatus: string;
  publishStatus: string;
  errorDetail: string;
}

function parseVideoStatus(status: GraphBody["status"]): ParsedVideoState {
  if (typeof status === "string") {
    const s = status.trim().toLowerCase();
    return { videoStatus: s, uploadStatus: "", processingStatus: "", publishingStatus: "", publishStatus: "", errorDetail: "" };
  }
  if (!status || typeof status !== "object") {
    return { videoStatus: "", uploadStatus: "", processingStatus: "", publishingStatus: "", publishStatus: "", errorDetail: "" };
  }
  const errMsg =
    status.uploading_phase?.errors?.[0]?.message ??
    status.processing_phase?.errors?.[0]?.message ??
    status.publishing_phase?.errors?.[0]?.message ??
    "";
  return {
    videoStatus: (status.video_status ?? "").trim().toLowerCase(),
    uploadStatus: (status.uploading_phase?.status ?? "").trim().toLowerCase(),
    processingStatus: (status.processing_phase?.status ?? "").trim().toLowerCase(),
    publishingStatus: (status.publishing_phase?.status ?? "").trim().toLowerCase(),
    publishStatus: (status.publishing_phase?.publish_status ?? "").trim().toLowerCase(),
    errorDetail: errMsg ? sanitizeFacebookText(errMsg) : "",
  };
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createFacebookAdapter(endpoints: FacebookEndpoints = FACEBOOK_ENDPOINTS, options: FacebookOptions = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? 10_000;
  const maxPolls = options.maxPolls ?? 10;
  const sleep = options.sleep ?? realSleep;

  async function call(res: Response): Promise<GraphBody> {
    const json = (await res.json().catch(() => ({}))) as GraphBody;
    if (!res.ok || json.error) throw facebookError(res.status, json);
    return json;
  }

  const graphUrl = (path: string) => `${endpoints.graph}/${config().version}${path}`;
  const graphVideoUrl = (path: string) => `${endpoints.graphVideo}/${config().version}${path}`;

  /** Graph API call with Bearer token in header (never in the URL). */
  async function graph(method: "GET" | "POST", path: string, token: string, params: Record<string, string> = {}) {
    const query = method === "GET" && Object.keys(params).length ? `?${new URLSearchParams(params)}` : "";
    const res = await fetch(`${graphUrl(path)}${query}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: method === "POST" ? new URLSearchParams(params) : undefined,
    });
    return call(res);
  }

  async function exchangeCode(code: string): Promise<string> {
    const cfg = config();
    const q = new URLSearchParams({
      client_id: cfg.metaAppId(),
      client_secret: cfg.metaAppSecret(),
      redirect_uri: cfg.redirectUri,
      code,
    });
    const body = await call(await fetch(`${graphUrl("/oauth/access_token")}?${q}`));
    if (!body.access_token) throw new PlatformError("oauth_failed", "Facebook did not return an access token.");
    let userToken = body.access_token;

    // If Meta returned a short-lived user token (< 30 days), exchange it best-effort for a long-lived token
    // so derived Page Access Tokens do not expire.
    if (body.expires_in && body.expires_in > 0 && body.expires_in < SHORT_TOKEN_THRESHOLD_SECONDS) {
      try {
        const longQ = new URLSearchParams({
          grant_type: "fb_exchange_token",
          client_id: cfg.metaAppId(),
          client_secret: cfg.metaAppSecret(),
          fb_exchange_token: userToken,
        });
        const longRes = await fetch(`${graphUrl("/oauth/access_token")}?${longQ}`);
        const longBody = (await longRes.json().catch(() => ({}))) as GraphBody;
        if (longRes.ok && !longBody.error && longBody.access_token) {
          userToken = longBody.access_token;
        }
      } catch {
        /* best-effort: keep the initial token */
      }
    }
    return userToken;
  }

  async function listPages(userToken: string): Promise<PageEntry[]> {
    const primary = await graph("GET", "/me/accounts", userToken, { fields: "id,name,tasks,access_token" });
    const pages = (primary.data ?? []).filter((p) => p.id !== undefined && p.id !== null && Boolean(p.access_token));
    if (pages.length > 0) return pages;

    // Fallback for Business Integration System User tokens (SUAT), which expose Pages on /me/assigned_pages.
    try {
      const assigned = await graph("GET", "/me/assigned_pages", userToken, { fields: "id,name,tasks,access_token" });
      return (assigned.data ?? []).filter((p) => p.id !== undefined && p.id !== null && Boolean(p.access_token));
    } catch {
      return [];
    }
  }

  /** Connects every Facebook Page shared in this login, each with its own non-expiring Page Access Token. */
  async function connectAll(code: string): Promise<ConnectedAccount[]> {
    const userToken = await exchangeCode(code);
    const pages = await listPages(userToken);
    if (pages.length === 0) {
      throw new PlatformError(
        "no_account",
        "No Facebook Page with publishing access was shared with the app. Connect again and select at least one Page you manage.",
      );
    }
    return pages.map((p) => ({
      accessToken: p.access_token!,
      refreshToken: null,
      expiresAt: null,
      scopes: FACEBOOK_SCOPES,
      externalId: String(p.id),
      displayName: p.name?.trim() || String(p.id),
    }));
  }

  /** Cheap check that tells whether a stored Page Access Token still works. */
  async function checkToken(pageToken: string): Promise<void> {
    await graph("GET", "/me", pageToken, { fields: "id,name" });
  }

  /** Only follow upload_url if it points at the configured rupload origin; otherwise use our fallback URL. */
  function safeRuploadUrl(videoId: string, returned: string | undefined): string {
    const fallback = `${endpoints.rupload}/video-upload/${config().version}/${videoId}`;
    try {
      if (returned && new URL(returned).origin === new URL(endpoints.rupload).origin) return returned;
    } catch {
      /* fall through to fallback */
    }
    return fallback;
  }

  async function uploadToRuploadViaUrl(url: string, token: string, fileUrl: string): Promise<void> {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `OAuth ${token}`,
          file_url: fileUrl,
        },
      });
    } catch (e) {
      throw new PlatformError(
        "upload_interrupted",
        `Could not reach Facebook upload server (${(e as Error)?.message ?? "network error"}).`,
        true,
      );
    }
    const body = (await res.json().catch(() => ({}))) as GraphBody;
    if (res.ok && body.success !== false && !body.error) return;
    if (res.status === 401 || body.error?.code === 190) throw facebookError(res.status, body);
    const retriable = body.debug_info?.retriable ?? (res.status === 429 || res.status >= 500);
    const detail = formatFacebookErrorDetail(body.error);
    const why = detail || (body.debug_info?.message ?? body.message ? `: ${sanitizeFacebookText(body.debug_info?.message ?? body.message ?? "")}` : "");
    throw new PlatformError("facebook_upload_failed", `Facebook did not accept the video URL (HTTP ${res.status})${why}.`, retriable);
  }

  async function uploadToRuploadBinary(
    url: string,
    token: string,
    file: string,
    total: number,
    onBytes: (sent: number, total: number) => void,
    hintOpts: { suggestMediaUrl: boolean; ruploadMaxMb: number },
  ): Promise<void> {
    const largeFileHint =
      hintOpts.suggestMediaUrl && total > hintOpts.ruploadMaxMb * 1024 * 1024
        ? ` For files larger than ${hintOpts.ruploadMaxMb} MB, configure MEDIA_PUBLIC_URL to use temporary links via apps/media.`
        : "";
    const source = createReadStream(file);
    let sent = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        sent += chunk.length;
        onBytes(sent, total);
        cb(null, chunk);
      },
    });
    source.on("error", (e) => counter.destroy(e));
    source.pipe(counter);

    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `OAuth ${token}`,
          "content-type": "application/octet-stream",
          offset: "0",
          file_size: String(total),
          "content-length": String(total),
        },
        body: Readable.toWeb(counter) as ReadableStream,
        duplex: "half",
      } as RequestInit);
    } catch (e) {
      source.destroy();
      throw new PlatformError(
        "upload_interrupted",
        `The upload to Facebook was interrupted (${(e as Error)?.message ?? "network error"}).${largeFileHint}`,
        true,
      );
    }
    const body = (await res.json().catch(() => ({}))) as GraphBody;
    if (res.ok && body.success !== false && !body.error) return;
    if (res.status === 401 || body.error?.code === 190) throw facebookError(res.status, body);
    const retriable = body.debug_info?.retriable ?? (res.status === 429 || res.status >= 500);
    const detail = formatFacebookErrorDetail(body.error);
    const why = detail || (body.debug_info?.message ?? body.message ? `: ${sanitizeFacebookText(body.debug_info?.message ?? body.message ?? "")}` : "");
    throw new PlatformError(
      "facebook_upload_failed",
      `Facebook did not accept the video (HTTP ${res.status})${why}.${largeFileHint}`,
      retriable,
    );
  }

  async function fetchPermalink(videoId: string, token: string): Promise<string> {
    try {
      const m = await graph("GET", `/${videoId}`, token, { fields: "status,permalink_url" });
      return resolvePermalink(m.permalink_url);
    } catch {
      return "https://www.facebook.com/";
    }
  }

  async function publishReel(input: PublishInput, pageId: string, token: string): Promise<PublishResult> {
    const progress = input.onProgress ?? (() => undefined);
    const description = truncate(typeof input.fields.caption === "string" ? input.fields.caption : "", LIMITS.facebook.caption);
    const title = typeof input.fields.title === "string" ? input.fields.title.trim().slice(0, 255) : "";
    const mode = options.uploadMode ?? facebookUploadMode();
    const ruploadMaxMb = options.ruploadMaxMb ?? facebookRuploadMaxMb();
    const mediaUrls = options.mediaUrls;

    let videoId = input.remoteRef ?? null;
    let returnedUploadUrl: string | undefined;
    let uploadAlreadyComplete = false;
    let mediaToken: string | null = null;

    const revokeMediaToken = async () => {
      if (!mediaToken || !mediaUrls) return;
      const t = mediaToken;
      mediaToken = null;
      await mediaUrls.revoke(t).catch(() => undefined);
    };

    if (videoId) {
      const info = await graph("GET", `/${videoId}`, token, { fields: "status,permalink_url" });
      const s = parseVideoStatus(info.status);
      if (
        s.publishingStatus === "complete" ||
        s.publishStatus === "published" ||
        s.videoStatus === "published" ||
        s.videoStatus === "ready"
      ) {
        progress(100);
        return { externalId: videoId, url: resolvePermalink(info.permalink_url) };
      }
      if (s.videoStatus === "error" || s.videoStatus === "expired" || s.uploadStatus === "error" || s.processingStatus === "error") {
        videoId = null;
        await input.onRemoteRef?.(null);
      } else if (s.uploadStatus === "complete") {
        uploadAlreadyComplete = true;
      }
    }

    if (!videoId) {
      const total = (await stat(input.videoPath)).size;
      if (total <= 0) throw new PlatformError("video_invalid", "The video file is empty.");
      if (mode === "url" && !mediaUrls) {
        throw new PlatformError(
          "not_configured",
          "FACEBOOK_UPLOAD_MODE is set to 'url', but MEDIA_PUBLIC_URL is not configured with a valid https:// address.",
        );
      }
      const started = await graph("POST", `/${pageId}/video_reels`, token, { upload_phase: "start" });
      if (!started.video_id) throw new PlatformError("facebook_error", "Facebook did not return a Reel video_id.");
      videoId = String(started.video_id);
      returnedUploadUrl = started.upload_url;
      await input.onRemoteRef?.(videoId);
      progress(15);
    }

    if (!uploadAlreadyComplete) {
      const total = (await stat(input.videoPath)).size;
      if (total <= 0) throw new PlatformError("video_invalid", "The video file is empty.");
      let useFileUrl: boolean;
      if (mode === "url") {
        if (!mediaUrls) {
          throw new PlatformError(
            "not_configured",
            "FACEBOOK_UPLOAD_MODE is set to 'url', but MEDIA_PUBLIC_URL is not configured with a valid https:// address.",
          );
        }
        useFileUrl = true;
      } else if (mode === "rupload") {
        useFileUrl = false;
      } else {
        useFileUrl = Boolean(mediaUrls) && total > ruploadMaxMb * 1024 * 1024;
      }

      const targetUploadUrl = safeRuploadUrl(videoId, returnedUploadUrl);
      try {
        if (useFileUrl) {
          const grant = await mediaUrls!.create({
            path: input.videoPath,
            mime: input.videoMime || "video/mp4",
            size: total,
          });
          mediaToken = grant.token;
          await uploadToRuploadViaUrl(targetUploadUrl, token, grant.url);
          progress(75);
        } else {
          await uploadToRuploadBinary(
            targetUploadUrl,
            token,
            input.videoPath,
            total,
            (sent, bytes) => progress(15 + Math.round((sent / bytes) * 60)),
            { suggestMediaUrl: !mediaUrls, ruploadMaxMb },
          );
        }
      } catch (e) {
        await revokeMediaToken();
        if (e instanceof PlatformError && !e.retryable) {
          await input.onRemoteRef?.(null);
        }
        throw e;
      }
    }

    progress(80);
    try {
      await graph("POST", `/${pageId}/video_reels`, token, {
        upload_phase: "finish",
        video_id: videoId,
        video_state: "PUBLISHED",
        ...(description ? { description } : {}),
        ...(title ? { title } : {}),
      });
    } catch (e) {
      if (e instanceof PlatformError) {
        if (!e.retryable) await revokeMediaToken();
        throw e;
      }
      await revokeMediaToken();
      throw new PlatformError(
        "publish_unconfirmed",
        "The connection dropped while publishing the Reel, so it is unknown whether Facebook posted it. Check the Page before retrying.",
      );
    }
    await revokeMediaToken();

    const url = await fetchPermalink(videoId, token);
    progress(100);
    return { externalId: videoId, url };
  }

  async function publishPageVideo(input: PublishInput, pageId: string, token: string): Promise<PublishResult> {
    const mediaUrls = options.mediaUrls;
    if (!mediaUrls) {
      throw new PlatformError(
        "not_configured",
        "Facebook Page Video publishing (> 90s) requires MEDIA_PUBLIC_URL to be configured with a valid https:// address so Facebook can download the video via apps/media.",
      );
    }
    const progress = input.onProgress ?? (() => undefined);
    const description = truncate(typeof input.fields.caption === "string" ? input.fields.caption : "", LIMITS.facebook.caption);
    const title = typeof input.fields.title === "string" ? input.fields.title.trim().slice(0, 255) : "";

    let videoId = input.remoteRef ?? null;
    let mediaToken: string | null = null;

    const revokeMediaToken = async () => {
      if (!mediaToken) return;
      const t = mediaToken;
      mediaToken = null;
      await mediaUrls.revoke(t).catch(() => undefined);
    };

    if (videoId) {
      const info = await graph("GET", `/${videoId}`, token, { fields: "status,permalink_url" });
      const s = parseVideoStatus(info.status);
      if (s.videoStatus === "ready" || s.videoStatus === "published" || s.uploadStatus === "complete") {
        progress(100);
        return { externalId: videoId, url: resolvePermalink(info.permalink_url) };
      }
      if (s.videoStatus === "error" || s.videoStatus === "expired" || s.uploadStatus === "error" || s.processingStatus === "error") {
        videoId = null;
        await input.onRemoteRef?.(null);
      }
    }

    if (!videoId) {
      const total = (await stat(input.videoPath)).size;
      if (total <= 0) throw new PlatformError("video_invalid", "The video file is empty.");
      const grant = await mediaUrls.create({
        path: input.videoPath,
        mime: input.videoMime || "video/mp4",
        size: total,
      });
      mediaToken = grant.token;

      let created: GraphBody;
      try {
        const res = await fetch(graphVideoUrl(`/${pageId}/videos`), {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: new URLSearchParams({
            file_url: grant.url,
            ...(title ? { title } : {}),
            ...(description ? { description } : {}),
          }),
        });
        created = await call(res);
      } catch (e) {
        await revokeMediaToken();
        throw e;
      }
      if (!created.id) {
        await revokeMediaToken();
        throw new PlatformError("facebook_error", "Facebook did not return a video ID.");
      }
      videoId = String(created.id);
      await input.onRemoteRef?.(videoId);
      progress(40);
    }

    // Brief status polling: wait for upload/processing when Meta reports in-progress states,
    // without failing an already-confirmed video if status comes back in a simplified form.
    for (let i = 0; i < maxPolls; i++) {
      let info: GraphBody;
      try {
        info = await graph("GET", `/${videoId}`, token, { fields: "status,permalink_url" });
      } catch (e) {
        if (e instanceof PlatformError && e.code === "reauth_required") {
          await revokeMediaToken();
          throw e;
        }
        // Video creation was already confirmed by POST /{pageId}/videos: keep best-effort link.
        await revokeMediaToken();
        progress(100);
        return { externalId: videoId, url: "https://www.facebook.com/" };
      }
      const s = parseVideoStatus(info.status);
      if (s.videoStatus === "error" || s.videoStatus === "expired" || s.uploadStatus === "error" || s.processingStatus === "error") {
        await revokeMediaToken();
        throw new PlatformError(
          "facebook_processing_failed",
          `Facebook could not process the video${s.errorDetail ? `: ${s.errorDetail}` : ""}.`,
        );
      }
      const stillUploading = s.uploadStatus === "in_progress" || s.uploadStatus === "not_started";
      const done = s.uploadStatus === "complete" || s.videoStatus === "ready" || s.videoStatus === "published";
      if (done || (!stillUploading && s.videoStatus !== "processing")) {
        await revokeMediaToken();
        progress(100);
        return { externalId: videoId, url: resolvePermalink(info.permalink_url) };
      }
      progress(40 + Math.round(((i + 1) / maxPolls) * 55));
      if (i < maxPolls - 1) await sleep(pollIntervalMs);
    }

    // Still uploading/processing after maxPolls: preserve temporary grant while BullMQ retries.
    throw new PlatformError("processing_timeout", "Facebook is still downloading or processing the video. Fanout will check again shortly.", true);
  }

  async function publish(input: PublishInput): Promise<PublishResult> {
    const token = input.tokens.accessToken;
    if (!token) throw new PlatformError("reauth_required", "No Facebook Page login is stored for this account. Reconnect it.");
    const pageId = input.accountExternalId;
    if (!pageId) throw new PlatformError("no_account", "The Facebook Page is not known. Reconnect it and try again.");
    const format: FacebookVideoFormat = input.fields.format === "video" ? "video" : "reel";
    return format === "video" ? publishPageVideo(input, pageId, token) : publishReel(input, pageId, token);
  }

  async function status(tokens: { accessToken: string | null }, externalId: string): Promise<RemoteStatus> {
    if (!tokens.accessToken) return "unknown";
    try {
      const b = await graph("GET", `/${externalId}`, tokens.accessToken, { fields: "id,status" });
      const s = parseVideoStatus(b.status);
      if (s.videoStatus === "error" || s.videoStatus === "expired") return "failed";
      if (s.videoStatus === "processing" || s.uploadStatus === "in_progress") return "processing";
      return "published";
    } catch {
      return "unknown";
    }
  }

  const adapter: PlatformAdapter & { connectAll: typeof connectAll; checkToken: typeof checkToken } = {
    platform: "FACEBOOK",

    getAuthUrl(state: string): string {
      const cfg = config();
      const params = cfg.configId
        ? new URLSearchParams({
            client_id: cfg.metaAppId(),
            config_id: cfg.configId,
            redirect_uri: cfg.redirectUri,
            response_type: "code",
            state,
          })
        : new URLSearchParams({
            client_id: cfg.metaAppId(),
            redirect_uri: cfg.redirectUri,
            scope: FACEBOOK_SCOPES.join(","),
            response_type: "code",
            state,
          });
      return `${endpoints.auth}?${params}`;
    },

    /** Interface method: first shared Page. The OAuth callback uses connectAll to save all Pages. */
    async connect(code: string): Promise<ConnectedAccount> {
      return (await connectAll(code))[0];
    },
    connectAll,
    checkToken,
    publish,
    status,
  };
  return adapter;
}

export const facebookAdapter = createFacebookAdapter();
