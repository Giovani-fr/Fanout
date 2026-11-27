import {
  NotImplementedError,
  PlatformError,
  type ConnectedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type RemoteStatus,
  type TokenSet,
} from "./types";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";

/** upload = videos.insert; readonly = channels.list (to show which channel is connected). */
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

export const YOUTUBE_CALLBACK_PATH = "/api/oauth/youtube/callback";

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

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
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
    throw new PlatformError(
      "oauth_failed",
      `Google login failed: ${json.error_description ?? json.error ?? res.status}`,
      res.status >= 500,
    );
  }
  return json;
}

function toTokenSet(t: TokenResponse, fallbackRefresh: string | null = null): TokenSet {
  return {
    accessToken: t.access_token ?? null,
    refreshToken: t.refresh_token ?? fallbackRefresh,
    expiresAt: t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null,
    scopes: t.scope ? t.scope.split(" ") : [],
  };
}

/** Returns a valid access token, refreshing it when it is about to expire. */
export async function refreshYouTubeTokens(tokens: TokenSet): Promise<TokenSet> {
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

export async function revokeYouTubeToken(token: string): Promise<void> {
  // Best effort: the local account is removed even if Google is unreachable.
  await fetch(REVOKE_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  }).catch(() => undefined);
}

export const youtubeAdapter: PlatformAdapter = {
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
    return `${AUTH_URL}?${params}`;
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
    const chRes = await fetch(`${CHANNELS_URL}?part=snippet&mine=true`, {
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

  // Implemented in the publishing step.
  publish(_input: PublishInput): Promise<PublishResult> {
    throw new NotImplementedError("YouTube publishing");
  },
  status(_tokens: TokenSet, _externalId: string): Promise<RemoteStatus> {
    throw new NotImplementedError("YouTube status");
  },
};
