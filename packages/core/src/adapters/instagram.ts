import {
  NotImplementedError,
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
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
 */
export interface InstagramEndpoints {
  /** Where the user logs in with Instagram or Facebook and picks the business portfolio. */
  auth: string;
  /** graph.facebook.com: code exchange and API calls (rupload.facebook.com is used only for video bytes). */
  graph: string;
}

export const INSTAGRAM_ENDPOINTS: InstagramEndpoints = {
  auth: "https://www.facebook.com/dialog/oauth",
  graph: "https://graph.facebook.com",
};

/** Permissions the configuration must grant. They are set in the configuration, never sent in the URL. */
export const INSTAGRAM_SCOPES = ["instagram_basic", "instagram_content_publish"];
export const INSTAGRAM_CALLBACK_PATH = "/api/oauth/instagram/callback";

/** The docs call v27.0 the latest. Override with INSTAGRAM_API_VERSION when Meta moves on. */
const DEFAULT_API_VERSION = "v27.0";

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
  error?: { message?: string; code?: number; type?: string; error_subcode?: number };
}

/** Turns a failed Meta response into a PlatformError with a readable message. */
export function instagramError(status: number, body: unknown): PlatformError {
  const b = (body ?? {}) as GraphBody;
  const err = b.error;
  const raw = err?.message ?? "";
  const detail = raw ? ` (${raw})` : "";

  if (/authorization code (has been used|has expired)|verification code/i.test(raw)) {
    return new PlatformError("code_used", "The Instagram login expired or was already used. Start the connection again.");
  }
  if (/account type is not business or creator/i.test(raw)) {
    return new PlatformError("no_account", "This Instagram account is not a professional account. Switch it to Business or Creator and connect again.");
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
