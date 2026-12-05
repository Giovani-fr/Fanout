import type { Platform } from "@prisma/client";

/** Platform-specific publication fields, editable by the user before publishing. */
export interface PublishFields {
  title?: string;
  description?: string;
  caption?: string;
  tags?: string[];
  hashtags?: string[];
  privacy?: "private" | "unlisted" | "public";
  [key: string]: unknown;
}

export interface TokenSet {
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
}

export interface ConnectedAccount extends TokenSet {
  externalId: string;
  displayName: string;
}

export interface RefreshedTokens {
  accessToken: string;
  expiresAt: Date | null;
  /** Returned when the platform rotates refresh tokens (e.g. TikTok invalidates the previous one). */
  refreshToken?: string | null;
  refreshExpiresAt?: Date | null;
  scopes?: string[];
}

export interface PublishInput {
  /** Credentials already decrypted by the caller. */
  tokens: TokenSet;
  /** Absolute path of the video file. */
  videoPath: string;
  /** MIME type of the video file (e.g. video/mp4), when known. */
  videoMime?: string | null;
  fields: PublishFields;
  /** Progress callback, 0-100. */
  onProgress?: (percent: number) => void;
  /** The account's ID on the platform (for Instagram, the Instagram user ID). */
  accountExternalId?: string;
  /**
   * Reference saved by an earlier attempt of this same target (Instagram: the media container), so a retry
   * resumes where it stopped instead of uploading again. Null on the first attempt.
   */
  remoteRef?: string | null;
  /** Persist (or clear, with null) the reference above. Awaited, so it is saved before the next step. */
  onRemoteRef?: (ref: string | null) => void | Promise<void>;
  /** Called when the platform rotates the access token. */
  onTokens?: (tokens: TokenSet) => void | Promise<void>;
}

export interface PublishResult {
  externalId: string;
  url: string;
}

export type RemoteStatus = "processing" | "published" | "failed" | "unknown";

/** Error with a code and a message that can be shown to the user. */
export class PlatformError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** When true, retrying later may work (network, quota reset). */
    public readonly retryable = false,
    /** Earliest time a retry makes sense (e.g. quota reset). */
    public readonly retryAt?: Date,
  ) {
    super(message);
    this.name = "PlatformError";
  }
}

export class NotImplementedError extends PlatformError {
  constructor(platform: string) {
    super("not_implemented", `${platform} is not supported yet.`);
  }
}

/** Supported platform identifiers (mirrors Prisma enum Platform). */
export const PLATFORMS = ["YOUTUBE", "INSTAGRAM", "TIKTOK", "THREADS", "FACEBOOK"] as const;

/** Same contract for every platform: adding a network does not touch the rest. */
export interface PlatformAdapter {
  readonly platform: Platform;
  /** How early before expiresAt the worker should proactively call refresh() (defaults to 60s). */
  readonly refreshBeforeExpiryMs?: number;
  /** Step 1 of OAuth: URL to send the user to. */
  getAuthUrl(state: string): string;
  /** Step 2 of OAuth: exchange the callback code for tokens and account info. */
  connect(code: string): Promise<ConnectedAccount>;
  /** Optional: exchange a refresh token for fresh credentials (including a rotated refresh token, if any). */
  refresh?(refreshToken: string): Promise<RefreshedTokens>;
  /** Optional: revoke a token at the platform on disconnect (best effort). */
  revoke?(token: string): Promise<void>;
  publish(input: PublishInput): Promise<PublishResult>;
  status(tokens: TokenSet, externalId: string): Promise<RemoteStatus>;
}
