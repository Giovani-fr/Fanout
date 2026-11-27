import type { Platform } from "@prisma/client";
import { tiktokAdapter } from "./stubs";
import { instagramAdapter } from "./instagram";
import { youtubeAdapter } from "./youtube";
import type { PlatformAdapter } from "./types";

export * from "./types";
export { refreshYouTubeTokens, revokeYouTubeToken, YOUTUBE_SCOPES, YOUTUBE_CALLBACK_PATH } from "./youtube";
export {
  INSTAGRAM_SCOPES,
  INSTAGRAM_CALLBACK_PATH,
  INSTAGRAM_TOKEN_DAYS,
  instagramAdapter,
  type InstagramEndpoints,
} from "./instagram";

const registry: Partial<Record<Platform, PlatformAdapter>> = {
  YOUTUBE: youtubeAdapter,
  INSTAGRAM: instagramAdapter,
  TIKTOK: tiktokAdapter,
};

export function registerAdapter(adapter: PlatformAdapter) {
  registry[adapter.platform] = adapter;
}

export function getAdapter(platform: Platform): PlatformAdapter {
  const adapter = registry[platform];
  if (!adapter) throw new Error(`No adapter registered for ${platform}`);
  return adapter;
}
