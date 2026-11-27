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

export interface PublishInput {
  /** Credentials already decrypted by the caller. */
  tokens: TokenSet;
  /** Absolute path of the video file. */
  videoPath: string;
  fields: PublishFields;
  /** Progress callback, 0-100. */
  onProgress?: (percent: number) => void;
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

/** Same contract for every platform: adding a network does not touch the rest. */
export interface PlatformAdapter {
  readonly platform: Platform;
  /** Step 1 of OAuth: URL to send the user to. */
  getAuthUrl(state: string): string;
  /** Step 2 of OAuth: exchange the callback code for tokens and account info. */
  connect(code: string): Promise<ConnectedAccount>;
  publish(input: PublishInput): Promise<PublishResult>;
  status(tokens: TokenSet, externalId: string): Promise<RemoteStatus>;
}
