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
 * - Publishing (`Direct Post` + `Inbox/Draft`) is implemented in the next step.
 */
export interface TikTokEndpoints {
  /** Where the user signs in with TikTok (default: https://www.tiktok.com/v2/auth/authorize/). */
  auth: string;
  /** Open API v2 base URL (default: https://open.tiktokapis.com). */
  api: string;
}

export const TIKTOK_ENDPOINTS: TikTokEndpoints = {
  auth: "https://www.tiktok.com/v2/auth/authorize/",
  api: "https://open.tiktokapis.com",
};

export const TIKTOK_SCOPES = ["user.info.basic", "video.publish", "video.upload"];
export const TIKTOK_CALLBACK_PATH = "/api/oauth/tiktok/callback";

export type TikTokPublishMode = "direct" | "inbox";

export function tiktokPublishMode(env: NodeJS.ProcessEnv = process.env): TikTokPublishMode {
  return (env.TIKTOK_PUBLISH_MODE ?? "direct").toLowerCase() === "inbox" ? "inbox" : "direct";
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

  if (status === 401 || REAUTH_CODES.has(code)) {
    return new PlatformError("reauth_required", `TikTok rejected the stored login${detail}. Reconnect the account.`);
  }
  if (status === 429 || status >= 500 || code === "rate_limit_exceeded" || code === "internal_error") {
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

export function createTikTokAdapter(endpoints: TikTokEndpoints = TIKTOK_ENDPOINTS) {
  const apiBase = endpoints.api.replace(/\/$/, "");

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

  const adapter: PlatformAdapter & { refresh: typeof refresh; revoke: typeof revoke } = {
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

    async publish(_input: PublishInput): Promise<PublishResult> {
      throw new PlatformError("not_implemented", "TikTok publishing will be enabled in the next step.");
    },

    async status(_tokens: TokenSet, _externalId: string): Promise<RemoteStatus> {
      return "unknown";
    },
  };

  return adapter;
}

export const tiktokAdapter = createTikTokAdapter();
