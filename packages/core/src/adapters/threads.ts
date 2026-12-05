import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { LIMITS, truncateBytes } from "../adapt";
import type { InstagramMediaUrls } from "./instagram";
import {
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type RefreshedTokens,
  type RemoteStatus,
} from "./types";

/**
 * Meta Threads API (graph.threads.net).
 * Docs read on 2026-12-05: developers.facebook.com (Threads API).
 *
 * OAuth flow (separate from Facebook/Instagram):
 *   1. Authorize at https://threads.net/oauth/authorize (scope: threads_basic,threads_content_publish)
 *   2. Exchange code at POST https://graph.threads.net/oauth/access_token -> short-lived token (1h)
 *   3. Immediately exchange at GET https://graph.threads.net/access_token?grant_type=th_exchange_token -> long-lived token (60d)
 *   4. Profile lookup at GET https://graph.threads.net/v1.0/me?fields=id,username,name
 *   5. Refresh long-lived token (>= 24h old, before expiry) at GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token
 *
 * Publishing a video uses a temporary public HTTPS video_url (served by apps/media via MEDIA_PUBLIC_URL):
 *   1. POST /v1.0/{user_id}/threads  (media_type=VIDEO, video_url, text) -> container id (saved in remoteRef)
 *   2. Poll GET /v1.0/{container_id}?fields=status,error_message until FINISHED
 *   3. POST /v1.0/{user_id}/threads_publish  (creation_id) -> media id; revoke temporary media token
 *   4. GET /v1.0/{media_id}?fields=permalink (best effort)
 */
export interface ThreadsEndpoints {
  /** Where the user logs in to Threads. */
  auth: string;
  /** graph.threads.net: OAuth exchange, token refresh and Graph v1.0 calls. */
  graph: string;
}

export interface ThreadsOptions {
  /** Pause between container status checks (default 15_000 ms). */
  pollIntervalMs?: number;
  /** Maximum status checks per attempt (default 20). */
  maxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Provider of temporary HTTPS links served by apps/media (required for Threads video_url). */
  mediaUrls?: InstagramMediaUrls;
}

export const THREADS_ENDPOINTS: ThreadsEndpoints = {
  auth: "https://threads.net/oauth/authorize",
  graph: "https://graph.threads.net",
};

export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"];
export const THREADS_CALLBACK_PATH = "/api/oauth/threads/callback";
export const THREADS_MAX_VIDEO_BYTES = 1024 * 1024 * 1024; // 1 GB
export const THREADS_REFRESH_BEFORE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const ALLOWED_EXTENSIONS = new Set([".mp4", ".mov"]);

function required(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) throw new PlatformError("not_configured", `${name} is missing in .env. ${hint}`);
  return value;
}

function config() {
  const redirectUri =
    process.env.THREADS_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${THREADS_CALLBACK_PATH}`;
  return {
    redirectUri,
    appId: () => required("THREADS_APP_ID", "Use the Threads App ID (Meta App Dashboard > Use cases > Access the Threads API > Settings)."),
    appSecret: () =>
      required("THREADS_APP_SECRET", "Use the Threads App Secret (Meta App Dashboard > Use cases > Access the Threads API > Settings)."),
  };
}

interface ThreadsErrorObject {
  message?: string;
  code?: number;
  type?: string;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
}

interface ThreadsBody {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  user_id?: string | number;
  id?: string | number;
  username?: string;
  name?: string;
  status?: string;
  error_message?: string;
  error_type?: string;
  code?: number;
  permalink?: string;
  error?: ThreadsErrorObject;
}

/** Strips temporary media tokens and sensitive query params if Meta echoes a URL in an error message. */
function sanitizeThreadsText(text: string): string {
  return text
    .replace(/\/media\/[A-Za-z0-9_-]{16,}(?:\.(?:mp4|mov))?/g, "/media/<redacted>")
    .replace(/(access_token|client_secret)=[^&\s)]+/gi, "$1=<redacted>");
}

function formatThreadsErrorDetail(err: ThreadsErrorObject | undefined): string {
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
  return parts.length ? ` (${sanitizeThreadsText(parts.join(" — "))})` : "";
}

/** Turns a failed Threads API response into a PlatformError with a readable, sanitized message. */
export function threadsError(status: number, body: unknown): PlatformError {
  const b = (body ?? {}) as ThreadsBody;
  const err: ThreadsErrorObject | undefined =
    b.error ?? (b.error_message || b.error_type || b.code !== undefined ? { message: b.error_message, type: b.error_type, code: b.code } : undefined);
  const raw = err?.message ?? "";
  const detail = formatThreadsErrorDetail(err);

  if (/authorization code (has been used|has expired)|invalid verification code|matching code was not found/i.test(raw)) {
    return new PlatformError("code_used", "The Threads login expired or was already used. Start the connection again.");
  }
  // Meta uses type="OAuthException" for parameter errors (e.g. code 100); only HTTP 401 or code 190 means invalid login.
  if (status === 401 || err?.code === 190) {
    return new PlatformError("reauth_required", `Threads rejected the stored login${detail}. Reconnect the account.`);
  }
  if (status === 429 || status >= 500) {
    return new PlatformError("threads_unavailable", `Threads is temporarily unavailable (HTTP ${status})${detail}.`, true);
  }
  return new PlatformError("threads_error", `Threads refused the request (HTTP ${status})${detail}.`);
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createThreadsAdapter(endpoints: ThreadsEndpoints = THREADS_ENDPOINTS, options: ThreadsOptions = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? 15_000;
  const maxPolls = options.maxPolls ?? 20;
  const sleep = options.sleep ?? realSleep;

  async function call(res: Response): Promise<ThreadsBody> {
    const json = (await res.json().catch(() => ({}))) as ThreadsBody;
    if (!res.ok || json.error) throw threadsError(res.status, json);
    return json;
  }

  const graphUrl = (path: string) => `${endpoints.graph}/v1.0${path}`;

  /** Graph v1.0 call with the token in a Bearer header (never in the URL). */
  async function graph(method: "GET" | "POST", path: string, token: string, params: Record<string, string> = {}) {
    const query = method === "GET" && Object.keys(params).length ? `?${new URLSearchParams(params)}` : "";
    const res = await fetch(`${graphUrl(path)}${query}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: method === "POST" ? new URLSearchParams(params) : undefined,
    });
    return call(res);
  }

  /** Step 1: authorization code -> short-lived token (1h). */
  async function exchangeCodeForShortToken(code: string) {
    const cfg = config();
    const body = new URLSearchParams({
      client_id: cfg.appId(),
      client_secret: cfg.appSecret(),
      grant_type: "authorization_code",
      redirect_uri: cfg.redirectUri,
      code,
    });
    const res = await fetch(`${endpoints.graph}/oauth/access_token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const json = await call(res);
    if (!json.access_token) throw new PlatformError("oauth_failed", "Threads did not return a short-lived access token.");
    return { accessToken: json.access_token, userId: json.user_id !== undefined ? String(json.user_id) : undefined };
  }

  /** Step 2: short-lived token -> long-lived token (60 days). */
  async function exchangeShortForLongToken(shortToken: string) {
    const cfg = config();
    const q = new URLSearchParams({
      grant_type: "th_exchange_token",
      client_secret: cfg.appSecret(),
      access_token: shortToken,
    });
    const json = await call(await fetch(`${endpoints.graph}/access_token?${q}`));
    if (!json.access_token) throw new PlatformError("oauth_failed", "Threads did not return a long-lived access token.");
    const expiresAt = json.expires_in && json.expires_in > 0 ? new Date(Date.now() + json.expires_in * 1000) : null;
    return { accessToken: json.access_token, expiresAt };
  }

  /** Refreshes a long-lived Threads token (valid when >= 24h old and before expiry). */
  async function refresh(token: string): Promise<RefreshedTokens> {
    const q = new URLSearchParams({
      grant_type: "th_refresh_token",
      access_token: token,
    });
    const json = await call(await fetch(`${endpoints.graph}/refresh_access_token?${q}`));
    if (!json.access_token) throw new PlatformError("reauth_required", "Threads did not return a refreshed access token. Reconnect the account.");
    const expiresAt = json.expires_in && json.expires_in > 0 ? new Date(Date.now() + json.expires_in * 1000) : null;
    // Threads uses the long-lived token itself for future refreshes.
    return { accessToken: json.access_token, expiresAt, refreshToken: json.access_token };
  }

  async function connect(code: string): Promise<ConnectedAccount> {
    const short = await exchangeCodeForShortToken(code);
    const long = await exchangeShortForLongToken(short.accessToken);
    const me = await graph("GET", "/me", long.accessToken, { fields: "id,username,name" });
    const externalId = me.id !== undefined ? String(me.id) : (short.userId ?? "");
    if (!externalId) throw new PlatformError("oauth_failed", "Threads did not return a user ID.");
    const displayName = (me.username?.replace(/^@/, "") || me.name || externalId).trim();
    return {
      accessToken: long.accessToken,
      // Store the long-lived token as refreshToken so the worker's refresh flow can renew it automatically.
      refreshToken: long.accessToken,
      expiresAt: long.expiresAt,
      scopes: THREADS_SCOPES,
      externalId,
      displayName,
    };
  }

  async function containerStatus(container: string, token: string): Promise<{ status: string; errorMessage: string }> {
    const b = await graph("GET", `/${container}`, token, { fields: "status,error_message" });
    return { status: b.status ?? "UNKNOWN", errorMessage: b.error_message ?? "" };
  }

  async function waitUntilFinished(container: string, token: string, progress: (p: number) => void) {
    for (let i = 0; i < maxPolls; i++) {
      const s = await containerStatus(container, token);
      if (s.status === "FINISHED") return;
      if (s.status === "PUBLISHED") {
        throw new PlatformError(
          "already_published",
          "Threads already published this video in an earlier attempt, but Fanout did not record the link. Check the Threads profile.",
        );
      }
      if (s.status === "ERROR" || s.status === "EXPIRED") {
        const detail = s.errorMessage ? `: ${sanitizeThreadsText(s.errorMessage)}` : "";
        throw new PlatformError(
          "threads_processing_failed",
          s.status === "EXPIRED"
            ? "Threads dropped the upload because the container expired before publishing. Try again."
            : `Threads could not process the video${detail}.`,
        );
      }
      progress(30 + Math.round(((i + 1) / maxPolls) * 55));
      if (i < maxPolls - 1) await sleep(pollIntervalMs);
    }
    throw new PlatformError("processing_timeout", "Threads is still processing the video. Fanout will check again shortly.", true);
  }

  async function publish(input: PublishInput): Promise<PublishResult> {
    const token = input.tokens.accessToken;
    if (!token) throw new PlatformError("reauth_required", "No Threads login is stored for this account. Reconnect it.");
    const userId = input.accountExternalId;
    if (!userId) throw new PlatformError("no_account", "The Threads account is not known. Reconnect it and try again.");
    const mediaUrls = options.mediaUrls;
    if (!mediaUrls) {
      throw new PlatformError(
        "not_configured",
        "Threads video publishing requires MEDIA_PUBLIC_URL to be configured with a valid https:// address so Threads can download the video via apps/media.",
      );
    }

    const progress = input.onProgress ?? (() => undefined);
    const text = truncateBytes(typeof input.fields.caption === "string" ? input.fields.caption : "", LIMITS.threads.caption);

    let container = input.remoteRef ?? null;
    let alreadyFinished = false;
    let mediaToken: string | null = null;

    const revokeMediaToken = async () => {
      if (!mediaToken) return;
      const t = mediaToken;
      mediaToken = null;
      await mediaUrls.revoke(t).catch(() => undefined);
    };

    if (container) {
      const s = await containerStatus(container, token);
      if (s.status === "PUBLISHED") {
        throw new PlatformError(
          "already_published",
          "Threads already published this video in an earlier attempt, but Fanout did not record the link. Check the Threads profile.",
        );
      }
      if (s.status === "FINISHED") {
        alreadyFinished = true;
      } else if (s.status === "ERROR" || s.status === "EXPIRED") {
        container = null;
        await input.onRemoteRef?.(null);
      }
      // IN_PROGRESS: keep container and go straight to polling.
    }

    if (!container) {
      const ext = extname(input.videoPath).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        throw new PlatformError("video_invalid", "Threads supports only MP4 and MOV videos.");
      }
      const total = (await stat(input.videoPath)).size;
      if (total <= 0) {
        throw new PlatformError("video_invalid", "The video file is empty.");
      }
      if (total > THREADS_MAX_VIDEO_BYTES) {
        throw new PlatformError("video_invalid", "Threads videos must be 1 GB or smaller.");
      }

      const grant = await mediaUrls.create({
        path: input.videoPath,
        mime: input.videoMime || (ext === ".mov" ? "video/quicktime" : "video/mp4"),
        size: total,
      });
      mediaToken = grant.token;

      let created: ThreadsBody;
      try {
        created = await graph("POST", `/${userId}/threads`, token, {
          media_type: "VIDEO",
          video_url: grant.url,
          ...(text ? { text } : {}),
        });
      } catch (e) {
        await revokeMediaToken();
        throw e;
      }
      if (!created.id) {
        await revokeMediaToken();
        throw new PlatformError("threads_error", "Threads did not return a media container ID.");
      }
      container = String(created.id);
      await input.onRemoteRef?.(container);
      progress(30);
    }

    if (!alreadyFinished) {
      try {
        await waitUntilFinished(container, token, progress);
      } catch (e) {
        // Revoke on terminal container failures, but preserve the temporary link on retryable processing_timeout.
        if (e instanceof PlatformError && (e.code === "threads_processing_failed" || e.code === "already_published")) {
          await revokeMediaToken();
        }
        throw e;
      }
    }

    progress(85);
    let mediaId: string | undefined;
    try {
      const published = await graph("POST", `/${userId}/threads_publish`, token, { creation_id: container });
      mediaId = published.id !== undefined ? String(published.id) : undefined;
    } catch (e) {
      if (e instanceof PlatformError) throw e;
      throw new PlatformError(
        "publish_unconfirmed",
        "The connection dropped while publishing, so it is unknown whether Threads posted the video. Check the profile before retrying.",
      );
    } finally {
      await revokeMediaToken();
    }
    if (!mediaId) throw new PlatformError("threads_error", "Threads did not confirm the publication.");

    let url = "https://www.threads.net/";
    try {
      const m = await graph("GET", `/${mediaId}`, token, { fields: "permalink" });
      if (m.permalink) url = m.permalink;
    } catch {
      /* keep the generic link */
    }
    progress(100);
    return { externalId: mediaId, url };
  }

  async function status(tokens: { accessToken: string | null }, externalId: string): Promise<RemoteStatus> {
    if (!tokens.accessToken) return "unknown";
    try {
      await graph("GET", `/${externalId}`, tokens.accessToken, { fields: "id" });
      return "published";
    } catch {
      return "unknown";
    }
  }

  const adapter: PlatformAdapter = {
    platform: "THREADS",
    refreshBeforeExpiryMs: THREADS_REFRESH_BEFORE_EXPIRY_MS,

    getAuthUrl(state: string): string {
      const cfg = config();
      cfg.appSecret();
      const params = new URLSearchParams({
        client_id: cfg.appId(),
        redirect_uri: cfg.redirectUri,
        scope: THREADS_SCOPES.join(","),
        response_type: "code",
        state,
      });
      return `${endpoints.auth}?${params}`;
    },

    connect,
    refresh,
    publish,
    status,
  };
  return adapter;
}

export const threadsAdapter = createThreadsAdapter();
