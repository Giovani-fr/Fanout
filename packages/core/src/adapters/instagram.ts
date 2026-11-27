import {
  NotImplementedError,
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type TokenSet,
} from "./types";

/**
 * Instagram API with Instagram Login (professional account, no Facebook Page).
 * Docs checked on 2026-11-27: developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
 */
export interface InstagramEndpoints {
  /** Where the user approves the app. */
  auth: string;
  /** Authorization code -> short-lived token (1 h). */
  token: string;
  /** graph.instagram.com: long-lived exchange, refresh and API calls. */
  graph: string;
}

export const INSTAGRAM_ENDPOINTS: InstagramEndpoints = {
  auth: "https://www.instagram.com/oauth/authorize",
  token: "https://api.instagram.com/oauth/access_token",
  graph: "https://graph.instagram.com",
};

export const INSTAGRAM_SCOPES = ["instagram_business_basic", "instagram_business_content_publish"];
export const INSTAGRAM_CALLBACK_PATH = "/api/oauth/instagram/callback";

/** Long-lived tokens last 60 days and die if they are not refreshed in that time. */
export const INSTAGRAM_TOKEN_DAYS = 60;

/** The docs examples use this version. Override with INSTAGRAM_API_VERSION when Meta moves on. */
const DEFAULT_API_VERSION = "v27.0";

function config() {
  const appId = process.env.INSTAGRAM_APP_ID;
  const appSecret = process.env.INSTAGRAM_APP_SECRET;
  if (!appId || !appSecret) {
    throw new PlatformError(
      "not_configured",
      "Instagram credentials are missing. Set INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET in .env (the Instagram app ID, not the Meta app ID).",
    );
  }
  const redirectUri =
    process.env.INSTAGRAM_REDIRECT_URI ||
    `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${INSTAGRAM_CALLBACK_PATH}`;
  const version = process.env.INSTAGRAM_API_VERSION || DEFAULT_API_VERSION;
  return { appId, appSecret, redirectUri, version };
}

interface MetaBody {
  access_token?: string;
  expires_in?: number;
  user_id?: string | number;
  permissions?: string | string[];
  username?: string;
  data?: { access_token?: string; user_id?: string | number; permissions?: string | string[]; username?: string }[];
  error?: { message?: string; code?: number; type?: string } | string;
  error_message?: string;
  error_type?: string;
  error_description?: string;
}

/** Meta documents a `data` array for these calls; older responses are flat. Accept both. */
function first(body: MetaBody) {
  return body.data?.[0] ?? body;
}

/** Turns a failed Meta response into a PlatformError with a readable message. */
export function instagramError(status: number, body: unknown): PlatformError {
  const b = (body ?? {}) as MetaBody;
  const err = typeof b.error === "object" ? b.error : undefined;
  const raw = b.error_message ?? b.error_description ?? err?.message ?? (typeof b.error === "string" ? b.error : "");
  const detail = raw ? ` (${raw})` : "";

  if (/code was not found or was already used|authorization code has expired/i.test(raw)) {
    return new PlatformError("code_used", "The Instagram login expired or was already used. Start the connection again.");
  }
  if (status === 401 || err?.type === "OAuthException") {
    return new PlatformError("reauth_required", `Instagram rejected the stored login${detail}. Reconnect the account.`);
  }
  if (status === 429 || status >= 500) {
    return new PlatformError("instagram_unavailable", `Instagram is temporarily unavailable (HTTP ${status}).`, true);
  }
  return new PlatformError("instagram_error", `Instagram refused the request (HTTP ${status})${detail}.`);
}

export function createInstagramAdapter(endpoints: InstagramEndpoints = INSTAGRAM_ENDPOINTS) {
  async function call(res: Response): Promise<MetaBody> {
    const json = (await res.json().catch(() => ({}))) as MetaBody;
    if (!res.ok || json.error || json.error_message) throw instagramError(res.status, json);
    return json;
  }

  /** Short-lived token (1 h) from the one-time authorization code. */
  async function exchangeCode(code: string) {
    const { appId, appSecret, redirectUri } = config();
    const res = await fetch(endpoints.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code,
      }),
    });
    const item = first(await call(res));
    if (!item.access_token) throw new PlatformError("oauth_failed", "Instagram did not return an access token.");
    const permissions = Array.isArray(item.permissions) ? item.permissions : (item.permissions ?? "").split(",");
    return { accessToken: item.access_token, permissions: permissions.map((p) => p.trim()).filter(Boolean) };
  }

  /** Long-lived token (60 days). Needs the app secret, so it only runs on the server. */
  async function exchangeForLongLived(shortToken: string) {
    const { appSecret } = config();
    const q = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: appSecret, access_token: shortToken });
    const body = await call(await fetch(`${endpoints.graph}/access_token?${q}`));
    if (!body.access_token) throw new PlatformError("oauth_failed", "Instagram did not return a long-lived token.");
    const seconds = body.expires_in ?? INSTAGRAM_TOKEN_DAYS * 86_400;
    return { accessToken: body.access_token, expiresAt: new Date(Date.now() + seconds * 1000) };
  }

  /**
   * Extends a long-lived token by another 60 days. Meta requires the token to be at least 24 hours
   * old and not expired yet. A token that was not refreshed within 60 days cannot be refreshed.
   */
  async function refreshToken(accessToken: string): Promise<TokenSet> {
    const q = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: accessToken });
    const body = await call(await fetch(`${endpoints.graph}/refresh_access_token?${q}`));
    if (!body.access_token) throw new PlatformError("refresh_failed", "Instagram did not return a refreshed token.");
    const seconds = body.expires_in ?? INSTAGRAM_TOKEN_DAYS * 86_400;
    return {
      accessToken: body.access_token,
      refreshToken: null,
      expiresAt: new Date(Date.now() + seconds * 1000),
      scopes: INSTAGRAM_SCOPES,
    };
  }

  const adapter: PlatformAdapter & { refreshToken: typeof refreshToken } = {
    platform: "INSTAGRAM",

    getAuthUrl(state: string): string {
      const { appId, redirectUri } = config();
      const params = new URLSearchParams({
        client_id: appId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: INSTAGRAM_SCOPES.join(","),
        state,
      });
      return `${endpoints.auth}?${params}`;
    },

    async connect(rawCode: string): Promise<ConnectedAccount> {
      // Meta appends "#_" to the redirect. It is not part of the code.
      const code = rawCode.replace(/#_$/, "");
      const short = await exchangeCode(code);

      const missing = INSTAGRAM_SCOPES.filter((s) => !short.permissions.includes(s));
      if (missing.length) {
        throw new PlatformError("scope_denied", "Permissions were not fully granted. Reconnect and accept every permission.");
      }

      const long = await exchangeForLongLived(short.accessToken);

      const { version } = config();
      const q = new URLSearchParams({ fields: "user_id,username", access_token: long.accessToken });
      const me = first(await call(await fetch(`${endpoints.graph}/${version}/me?${q}`)));
      const externalId = me.user_id ?? undefined;
      if (!externalId) {
        throw new PlatformError("no_account", "Could not read the Instagram account. Use a professional (business or creator) account.");
      }
      return {
        accessToken: long.accessToken,
        refreshToken: null,
        expiresAt: long.expiresAt,
        scopes: short.permissions,
        externalId: String(externalId),
        displayName: me.username ?? String(externalId),
      };
    },

    refreshToken,

    // Implemented in a later step of Phase 2.
    publish: async () => {
      throw new NotImplementedError("Instagram publishing");
    },
    status: async () => {
      throw new NotImplementedError("Instagram status");
    },
  };
  return adapter;
}

export const instagramAdapter = createInstagramAdapter();
