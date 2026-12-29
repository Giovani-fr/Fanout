import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { LIMITS, truncate } from "../adapt";
import { createMediaGrant, mediaLimits, type MediaGrant, type MediaGrantStore } from "../media-token";
import { describeProblems, validateReelsVideo } from "../video-check";
import {
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type RemoteStatus,
} from "./types";

/**
 * Instagram API with Unified Login (professional account, no Facebook Page, app owned by a business portfolio).
 * Docs read on 2026-11-27: developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
 *
 * How it works: a "configuration" created in the App Dashboard gives a config_id. The login URL carries that
 * config_id (and no scope). The code returned to the redirect URI is exchanged on graph.facebook.com for a
 * Business Integration System User token (SUAT). It belongs to the client's business portfolio, and its expiry is
 * chosen in the configuration (by default it does not expire). `/me` is the system user, not the Instagram account:
 * the accounts come from `/me/assigned_instagram_accounts`.
 *
 * Publishing a Reel supports two upload paths (defaults to `url` when MEDIA_PUBLIC_URL is configured, falling back to `rupload` otherwise; `auto` and `rupload` remain explicit opt-ins):
 *   A. Public temporary URL (`video_url` via `apps/media`) — default whenever MEDIA_PUBLIC_URL is configured,
 *      avoiding Meta's synchronous rupload HTTP 400 ProcessingFailedError on Reels:
 *      1. Create a temporary unguessable `/media/<token>` grant in Redis (apps/media)
 *      2. POST graph /<ig-user>/media  (media_type=REELS, video_url=<https://.../media/<token>>)  -> container id
 *      3. GET graph /<container>?fields=status_code  until FINISHED (revoke token once FINISHED or terminal ERROR/EXPIRED)
 *      4. POST graph /<ig-user>/media_publish  (creation_id)  -> media id;  GET /<media>?fields=permalink
 *   B. Resumable upload (rupload) — fallback when MEDIA_PUBLIC_URL is not configured, or when opted in via `rupload` / `auto`:
 *      1. POST graph /<ig-user>/media  (media_type=REELS, upload_type=resumable)  -> container id (+ upload uri)
 *      2. POST rupload /ig-api-upload/<version>/<container>  (Authorization: OAuth, content-type: application/octet-stream, offset, file_size, bytes)
 *      3. GET graph /<container>?fields=status_code  until FINISHED (docs: once a minute, at most 5 minutes)
 *      4. POST graph /<ig-user>/media_publish  (creation_id)  -> media id;  GET /<media>?fields=permalink
 *
 * The container id is saved on the target (remoteRef) right after step 1/2 so a retry resumes instead of starting over.
 */
export interface InstagramEndpoints {
  /** Where the user logs in with Instagram or Facebook and picks the business portfolio. */
  auth: string;
  /** graph.facebook.com: code exchange and API calls (rupload.facebook.com is used only for video bytes). */
  graph: string;
  /** rupload.facebook.com: only the video bytes go here. */
  rupload: string;
}

export type InstagramUploadMode = "auto" | "url" | "rupload";

export interface InstagramMediaUrls {
  create(grant: MediaGrant): Promise<{ token: string; url: string }>;
  revoke(token: string): Promise<void>;
}

export interface InstagramOptions {
  /** Pause between container status checks. The docs recommend once per minute. */
  pollIntervalMs?: number;
  /** Status checks per attempt. The docs say at most 5 minutes. */
  maxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Provider of temporary HTTPS links served by apps/media (enables video_url uploads). */
  mediaUrls?: InstagramMediaUrls;
  /** Override INSTAGRAM_UPLOAD_MODE ("auto" | "url" | "rupload"). */
  uploadMode?: InstagramUploadMode;
  /** Override INSTAGRAM_RUPLOAD_MAX_MB (default 15 MB). */
  ruploadMaxMb?: number;
}

export const INSTAGRAM_ENDPOINTS: InstagramEndpoints = {
  auth: "https://www.facebook.com/dialog/oauth",
  graph: "https://graph.facebook.com",
  rupload: "https://rupload.facebook.com",
};

/** Permissions the configuration must grant. They are set in the configuration, never sent in the URL. */
export const INSTAGRAM_SCOPES = ["instagram_basic", "instagram_content_publish"];
export const INSTAGRAM_CALLBACK_PATH = "/api/oauth/instagram/callback";
export const DEFAULT_RUPLOAD_MAX_MB = 15;

/** The docs call v27.0 the latest. Override with INSTAGRAM_API_VERSION when Meta moves on. */
const DEFAULT_API_VERSION = "v27.0";

export function instagramUploadMode(env: NodeJS.ProcessEnv = process.env): InstagramUploadMode {
  const raw = (env.INSTAGRAM_UPLOAD_MODE ?? "").trim().toLowerCase();
  if (raw === "url" || raw === "rupload" || raw === "auto") return raw;
  return parseMediaPublicUrl(env.MEDIA_PUBLIC_URL) ? "url" : "rupload";
}

export function instagramRuploadMaxMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.INSTAGRAM_RUPLOAD_MAX_MB);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_RUPLOAD_MAX_MB;
}

/**
 * Validates MEDIA_PUBLIC_URL. Must be a valid https:// URL (trailing slashes stripped).
 * Returns null when empty or invalid (calling onInvalid with a readable warning when invalid).
 */
export function parseMediaPublicUrl(
  raw: string | undefined = process.env.MEDIA_PUBLIC_URL,
  onInvalid?: (message: string) => void,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      onInvalid?.(`MEDIA_PUBLIC_URL must start with https:// (got "${trimmed}"); ignoring it.`);
      return null;
    }
    return trimmed.replace(/\/+$/, "");
  } catch {
    onInvalid?.(`MEDIA_PUBLIC_URL is not a valid HTTPS URL ("${trimmed}"); ignoring it.`);
    return null;
  }
}

/** Wraps a MediaGrantStore into an InstagramMediaUrls provider pointing at `<publicBaseUrl>/media/<token>`. */
export function createMediaUrlProvider(
  store: MediaGrantStore,
  publicBaseUrl: string,
  limits?: { ttlSeconds: number; maxRequests: number },
): InstagramMediaUrls {
  const base = publicBaseUrl.replace(/\/+$/, "");
  return {
    async create(grant: MediaGrant) {
      const { token } = await createMediaGrant(store, grant, limits ?? mediaLimits());
      return { token, url: `${base}/media/${token}` };
    },
    async revoke(token: string) {
      await store.revoke(token);
    },
  };
}

function required(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) throw new PlatformError("not_configured", `${name} is missing in .env. ${hint}`);
  return value;
}

function config() {
  const redirectUri =
    process.env.INSTAGRAM_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${INSTAGRAM_CALLBACK_PATH}`;
  return {
    redirectUri,
    version: process.env.INSTAGRAM_API_VERSION || DEFAULT_API_VERSION,
    metaAppId: () => required("META_APP_ID", "Use the Meta app ID (App Dashboard > App settings > Basic)."),
    metaAppSecret: () => required("META_APP_SECRET", "Use the Meta app secret (App Dashboard > App settings > Basic)."),
    configId: () =>
      required("INSTAGRAM_CONFIG_ID", "Create it in Use cases > Manage messaging & content on Instagram > API setup with Unified login."),
  };
}

interface GraphBody {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  data?: { id?: string | number; username?: string }[];
  id?: string;
  uri?: string;
  permalink?: string;
  status?: string;
  status_code?: string;
  video_status?: {
    uploading_phase?: { status?: string; bytes_transferred?: number };
    processing_phase?: { status?: string };
  };
  error?: {
    message?: string;
    code?: number;
    type?: string;
    error_subcode?: number;
    error_user_title?: string;
    error_user_msg?: string;
  };
}

/** Strips temporary media tokens or query tokens if Meta echoes a URL in an error message. */
function sanitizeMetaText(text: string): string {
  return text
    .replace(/\/media\/[A-Za-z0-9_-]{43}(?:\.(?:mp4|mov))?/g, "/media/<redacted>")
    .replace(/(access_token|client_secret)=[^&\s)]+/gi, "$1=<redacted>");
}

function formatMetaErrorDetail(err: GraphBody["error"]): string {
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
  return parts.length ? ` (${sanitizeMetaText(parts.join(" — "))})` : "";
}

/** Turns a failed Meta response into a PlatformError with a readable message. */
export function instagramError(status: number, body: unknown): PlatformError {
  const b = (body ?? {}) as GraphBody;
  const err = b.error;
  const raw = err?.message ?? "";
  const detail = formatMetaErrorDetail(err);

  if (/authorization code (has been used|has expired)|verification code/i.test(raw)) {
    return new PlatformError("code_used", "The Instagram login expired or was already used. Start the connection again.");
  }
  if (/account type is not business or creator/i.test(raw)) {
    return new PlatformError("no_account", "This Instagram account is not a professional account. Switch it to Business or Creator and connect again.");
  }
  // Meta also uses type="OAuthException" for parameter errors (e.g. code 100); only 401 or code 190 means invalid login.
  if (status === 401 || err?.code === 190) {
    return new PlatformError("reauth_required", `Instagram rejected the stored login${detail}. Reconnect the account.`);
  }
  if (status === 429 || status >= 500) {
    return new PlatformError("instagram_unavailable", `Instagram is temporarily unavailable (HTTP ${status}).`, true);
  }
  return new PlatformError("instagram_error", `Instagram refused the request (HTTP ${status})${detail}.`);
}

/** Error body of rupload.facebook.com, which differs from the Graph API one. */
interface UploadBody {
  success?: boolean;
  message?: string;
  debug_info?: { retriable?: boolean; type?: string; message?: string };
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createInstagramAdapter(endpoints: InstagramEndpoints = INSTAGRAM_ENDPOINTS, options: InstagramOptions = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? 60_000;
  const maxPolls = options.maxPolls ?? 5;
  const sleep = options.sleep ?? realSleep;

  async function call(res: Response): Promise<GraphBody> {
    const json = (await res.json().catch(() => ({}))) as GraphBody;
    if (!res.ok || json.error) throw instagramError(res.status, json);
    return json;
  }

  const graphUrl = (path: string) => `${endpoints.graph}/${config().version}${path}`;

  /** The one-time code becomes the system user token. Needs the app secret, so it only runs on the server. */
  async function exchangeCode(code: string) {
    const cfg = config();
    const q = new URLSearchParams({
      client_id: cfg.metaAppId(),
      client_secret: cfg.metaAppSecret(),
      redirect_uri: cfg.redirectUri,
      code,
    });
    const body = await call(await fetch(`${graphUrl("/oauth/access_token")}?${q}`));
    if (!body.access_token) throw new PlatformError("oauth_failed", "Instagram did not return an access token.");
    // The docs give no expires_in for this token. When it is absent (or zero) the token does not expire.
    const expiresAt = body.expires_in && body.expires_in > 0 ? new Date(Date.now() + body.expires_in * 1000) : null;
    return { accessToken: body.access_token, expiresAt };
  }

  /** Instagram accounts the client shared with the app. A login can share more than one. */
  async function assignedAccounts(accessToken: string) {
    const res = await fetch(`${graphUrl("/me/assigned_instagram_accounts")}?fields=id,username`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const body = await call(res);
    return (body.data ?? []).filter((a) => a.id !== undefined && a.id !== null);
  }

  /** Every Instagram account shared in this login, all with the same token. */
  async function connectAll(code: string): Promise<ConnectedAccount[]> {
    const { accessToken, expiresAt } = await exchangeCode(code);
    const accounts = await assignedAccounts(accessToken);
    if (accounts.length === 0) {
      throw new PlatformError(
        "no_account",
        "No Instagram account was shared with the app. Connect again, pick the business portfolio that owns the account and tick it. It must be a professional (business or creator) account.",
      );
    }
    return accounts.map((a) => ({
      accessToken,
      refreshToken: null,
      expiresAt,
      scopes: INSTAGRAM_SCOPES,
      externalId: String(a.id),
      displayName: a.username ?? String(a.id),
    }));
  }

  /**
   * Cheap call that tells whether the stored token still works. Throws PlatformError: `reauth_required`
   * when Meta rejects the token (removed from the portfolio, expired, revoked), retryable ones when Meta is down.
   */
  async function checkToken(accessToken: string): Promise<void> {
    await assignedAccounts(accessToken);
  }

  // ---------- publishing ----------

  /** Graph call with the token in a header (never in the URL). Params go in the query (GET) or a form body (POST). */
  async function graph(method: "GET" | "POST", path: string, token: string, params: Record<string, string> = {}) {
    const query = method === "GET" && Object.keys(params).length ? `?${new URLSearchParams(params)}` : "";
    const res = await fetch(`${graphUrl(path)}${query}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: method === "POST" ? new URLSearchParams(params) : undefined,
    });
    return call(res);
  }

  type ContainerState = {
    code: string;
    detail: string;
    hasUploadPhase: boolean;
    uploadComplete: boolean;
    /** Present only for resumable (rupload) containers that report upload progress; null for video_url containers. */
    bytesTransferred: number | null;
  };

  function isVideoStatusInvalidError(err: GraphBody["error"]): boolean {
    if (!err) return false;
    if (err.code === 100 && err.error_subcode === 2207065) return true;
    return /video_status/i.test(err.message ?? "") || /video_status/i.test(err.error_user_msg ?? "");
  }

  async function containerState(container: string, token: string, includeVideoStatus = false): Promise<ContainerState> {
    if (!includeVideoStatus) {
      const b = await graph("GET", `/${container}`, token, { fields: "id,status,status_code" });
      return {
        code: b.status_code ?? "UNKNOWN",
        detail: b.status ?? "",
        hasUploadPhase: false,
        uploadComplete: true,
        bytesTransferred: null,
      };
    }

    const query = new URLSearchParams({ fields: "id,status,status_code,video_status" });
    const res = await fetch(`${graphUrl(`/${container}`)}?${query}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    const b = (await res.json().catch(() => ({}))) as GraphBody;
    if ((!res.ok || b.error) && isVideoStatusInvalidError(b.error)) {
      // Meta rejects video_status (code 100, subcode 2207065) on non-resumable (video_url) containers.
      return containerState(container, token, false);
    }
    if (!res.ok || b.error) throw instagramError(res.status, b);
    const up = b.video_status?.uploading_phase;
    return {
      code: b.status_code ?? "UNKNOWN",
      detail: b.status ?? "",
      hasUploadPhase: Boolean(up),
      uploadComplete: up?.status === "complete",
      bytesTransferred: typeof up?.bytes_transferred === "number" ? up.bytes_transferred : null,
    };
  }

  /** Only follow the upload address Meta returned if it points at the rupload host we expect. */
  function uploadUrl(container: string, returned: string | undefined) {
    const own = `${endpoints.rupload}/ig-api-upload/${config().version}/${container}`;
    try {
      if (returned && new URL(returned).origin === new URL(endpoints.rupload).origin) return returned;
    } catch {
      /* fall through to our own address */
    }
    return own;
  }

  /** Sends the file (from byte `offset`) in one request. rupload documents no chunk protocol. */
  async function upload(
    url: string,
    token: string,
    file: string,
    offset: number,
    onBytes: (sent: number, total: number) => void,
    hintOpts: { suggestMediaUrl: boolean; ruploadMaxMb: number },
  ) {
    const total = (await stat(file)).size;
    const largeFileHint =
      hintOpts.suggestMediaUrl && total > hintOpts.ruploadMaxMb * 1024 * 1024
        ? ` For files larger than ${hintOpts.ruploadMaxMb} MB, configure MEDIA_PUBLIC_URL to use temporary links via apps/media.`
        : "";
    const source = createReadStream(file, { start: offset });
    let sent = offset;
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
          offset: String(offset),
          file_size: String(total),
          "content-length": String(total - offset),
        },
        body: Readable.toWeb(counter) as ReadableStream,
        duplex: "half",
      } as RequestInit);
    } catch (e) {
      source.destroy();
      // The container is saved, so the next attempt asks how many bytes arrived and continues from there.
      throw new PlatformError(
        "upload_interrupted",
        `The upload to Instagram was interrupted (${(e as Error)?.message ?? "network error"}).${largeFileHint}`,
        true,
      );
    }
    const body = (await res.json().catch(() => ({}))) as UploadBody & GraphBody;
    if (res.ok && body.success !== false && !body.error) return;
    if (res.status === 401 || body.error?.code === 190) throw instagramError(res.status, body);
    const retriable = body.debug_info?.retriable ?? (res.status === 429 || res.status >= 500);
    const why = body.debug_info?.message ?? body.message ?? "";
    throw new PlatformError(
      "instagram_upload_failed",
      `Instagram did not accept the video (HTTP ${res.status})${why ? `: ${why}` : ""}.${largeFileHint}`,
      retriable,
    );
  }

  /** Waits until Instagram finished processing the video. */
  async function waitUntilFinished(container: string, token: string, progress: (p: number) => void) {
    for (let i = 0; i < maxPolls; i++) {
      const s = await containerState(container, token, false);
      if (s.code === "FINISHED") return;
      if (s.code === "ERROR" || s.code === "EXPIRED") {
        throw new PlatformError(
          "instagram_processing_failed",
          s.code === "EXPIRED"
            ? "Instagram dropped the upload because it was not published within 24 hours. Try again."
            : `Instagram could not process the video${s.detail ? `: ${s.detail}` : ""}.`,
        );
      }
      progress(70 + Math.round(((i + 1) / maxPolls) * 25));
      if (i < maxPolls - 1) await sleep(pollIntervalMs);
    }
    throw new PlatformError("processing_timeout", "Instagram is still processing the video. Fanout will check again shortly.", true);
  }

  async function publish(input: PublishInput): Promise<PublishResult> {
    const token = input.tokens.accessToken;
    if (!token) throw new PlatformError("reauth_required", "No Instagram login is stored for this account. Reconnect it.");
    const igUser = input.accountExternalId;
    if (!igUser) throw new PlatformError("no_account", "The Instagram account is not known. Reconnect it and try again.");
    const progress = input.onProgress ?? (() => undefined);
    const caption = truncate(typeof input.fields.caption === "string" ? input.fields.caption : "", LIMITS.instagram.caption);
    const mediaUrls = options.mediaUrls;
    const envMode = (process.env.INSTAGRAM_UPLOAD_MODE ?? "").trim().toLowerCase();
    const explicitEnvMode: InstagramUploadMode | null =
      envMode === "url" || envMode === "rupload" || envMode === "auto" ? envMode : null;
    const mode: InstagramUploadMode = options.uploadMode ?? explicitEnvMode ?? (mediaUrls ? "url" : "rupload");
    const ruploadMaxMb = options.ruploadMaxMb ?? instagramRuploadMaxMb();

    let container = input.remoteRef ?? null;
    let uploadFrom: number | null = 0; // null = the bytes are already on Instagram (or fetched via video_url)
    let returnedUri: string | undefined;
    let mediaToken: string | null = null;

    const revokeMediaToken = async () => {
      if (!mediaToken || !mediaUrls) return;
      const t = mediaToken;
      mediaToken = null;
      await mediaUrls.revoke(t).catch(() => undefined);
    };

    if (container) {
      const s = await containerState(container, token, true);
      if (s.code === "PUBLISHED") {
        throw new PlatformError(
          "already_published",
          "Instagram already published this video in an earlier attempt, but Fanout did not record the link. Check the Instagram profile.",
        );
      }
      if (s.code === "ERROR" || s.code === "EXPIRED") {
        container = null; // that container is dead: start over
        await input.onRemoteRef?.(null);
      } else if (s.code === "FINISHED" || !s.hasUploadPhase || s.uploadComplete || s.bytesTransferred === null) {
        // Upload already finished, or this is a video_url container being downloaded by Meta (no uploading_phase.bytes_transferred).
        uploadFrom = null;
      } else {
        uploadFrom = s.bytesTransferred;
      }
    }

    if (!container) {
      // Fail here, on our side, instead of minutes later inside Instagram.
      const check = await validateReelsVideo(input.videoPath);
      if (check.errors.length) throw new PlatformError("video_invalid", describeProblems(check));

      const total = (await stat(input.videoPath)).size;
      let useVideoUrl: boolean;
      if (mode === "url") {
        if (!mediaUrls) {
          throw new PlatformError(
            "not_configured",
            "INSTAGRAM_UPLOAD_MODE is set to 'url', but MEDIA_PUBLIC_URL is not configured with a valid https:// address.",
          );
        }
        useVideoUrl = true;
      } else if (mode === "rupload") {
        useVideoUrl = false;
      } else {
        useVideoUrl = Boolean(mediaUrls) && total > ruploadMaxMb * 1024 * 1024;
      }

      if (useVideoUrl) {
        const grant = await mediaUrls!.create({
          path: input.videoPath,
          mime: input.videoMime || "video/mp4",
          size: total,
        });
        mediaToken = grant.token;
        let created: GraphBody;
        try {
          created = await graph("POST", `/${igUser}/media`, token, {
            media_type: "REELS",
            video_url: grant.url,
            ...(caption ? { caption } : {}),
          });
        } catch (e) {
          await revokeMediaToken();
          throw e;
        }
        if (!created.id) {
          await revokeMediaToken();
          throw new PlatformError("instagram_error", "Instagram did not return an upload container.");
        }
        container = created.id;
        await input.onRemoteRef?.(container);
        uploadFrom = null;
      } else {
        const created = await graph("POST", `/${igUser}/media`, token, {
          media_type: "REELS",
          upload_type: "resumable",
          ...(caption ? { caption } : {}),
        });
        if (!created.id) throw new PlatformError("instagram_error", "Instagram did not return an upload container.");
        container = created.id;
        returnedUri = created.uri;
        await input.onRemoteRef?.(container);
        uploadFrom = 0;
      }
    }

    if (uploadFrom !== null) {
      try {
        await upload(
          uploadUrl(container, returnedUri),
          token,
          input.videoPath,
          uploadFrom,
          (sent, total) => progress(Math.round((sent / total) * 70)),
          { suggestMediaUrl: !mediaUrls, ruploadMaxMb },
        );
      } catch (e) {
        if (e instanceof PlatformError && !e.retryable) {
          // A non-retriable rupload error (e.g. HTTP 400 ProcessingFailedError) leaves the container unusable:
          // clear remoteRef so a manual Retry creates a fresh container instead of reusing the dead one.
          await input.onRemoteRef?.(null);
        }
        throw e;
      }
    }
    progress(70);
    try {
      await waitUntilFinished(container, token, progress);
    } catch (e) {
      if (e instanceof PlatformError && e.code === "instagram_processing_failed") {
        await revokeMediaToken();
      }
      throw e;
    }
    await revokeMediaToken();

    let mediaId: string | undefined;
    try {
      mediaId = (await graph("POST", `/${igUser}/media_publish`, token, { creation_id: container })).id;
    } catch (e) {
      if (e instanceof PlatformError) throw e;
      // The request may have reached Instagram: retrying blindly could post twice.
      throw new PlatformError(
        "publish_unconfirmed",
        "The connection dropped while publishing, so it is unknown whether Instagram posted the video. Check the profile before retrying.",
      );
    }
    if (!mediaId) throw new PlatformError("instagram_error", "Instagram did not confirm the publication.");

    // The permalink field on this login type is not confirmed in the docs: never fail a published post over it.
    let url = "https://www.instagram.com/";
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

  const adapter: PlatformAdapter & { connectAll: typeof connectAll; checkToken: typeof checkToken } = {
    platform: "INSTAGRAM",

    getAuthUrl(state: string): string {
      const cfg = config();
      const params = new URLSearchParams({
        client_id: cfg.metaAppId(),
        config_id: cfg.configId(),
        redirect_uri: cfg.redirectUri,
        response_type: "code",
        // Shows both the Instagram and the Facebook login options.
        prompt: "login",
        state,
      });
      return `${endpoints.auth}?${params}`;
    },

    /** Interface method: first shared account. The OAuth callback uses connectAll to keep them all. */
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

export const instagramAdapter = createInstagramAdapter();
