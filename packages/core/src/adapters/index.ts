import type { Platform } from "@prisma/client";
import { instagramAdapter } from "./instagram";
import { threadsAdapter } from "./threads";
import { tiktokAdapter } from "./tiktok";
import { youtubeAdapter } from "./youtube";
import { NotImplementedError, type PlatformAdapter } from "./types";

export * from "./types";
export { refreshYouTubeTokens, revokeYouTubeToken, YOUTUBE_SCOPES, YOUTUBE_CALLBACK_PATH } from "./youtube";
export {
  DEFAULT_RUPLOAD_MAX_MB,
  INSTAGRAM_ENDPOINTS,
  INSTAGRAM_SCOPES,
  INSTAGRAM_CALLBACK_PATH,
  createInstagramAdapter,
  createMediaUrlProvider,
  instagramAdapter,
  instagramError,
  instagramRuploadMaxMb,
  instagramUploadMode,
  parseMediaPublicUrl,
  type InstagramEndpoints,
  type InstagramMediaUrls,
  type InstagramOptions,
  type InstagramUploadMode,
} from "./instagram";
export {
  TIKTOK_SCOPES,
  TIKTOK_CALLBACK_PATH,
  TIKTOK_ENDPOINTS,
  MIN_CHUNK_BYTES,
  MAX_CHUNK_BYTES,
  MAX_FINAL_CHUNK_BYTES,
  MAX_CHUNKS,
  DEFAULT_CHUNK_BYTES,
  createTikTokAdapter,
  planTikTokChunks,
  tiktokAdapter,
  tiktokError,
  tiktokPublishMode,
  type TikTokChunkPlan,
  type TikTokChunkRange,
  type TikTokCreatorInfo,
  type TikTokEndpoints,
  type TikTokOptions,
  type TikTokPublishMode,
} from "./tiktok";

export {
  THREADS_CALLBACK_PATH,
  THREADS_ENDPOINTS,
  THREADS_MAX_VIDEO_BYTES,
  THREADS_REFRESH_BEFORE_EXPIRY_MS,
  THREADS_SCOPES,
  createThreadsAdapter,
  threadsAdapter,
  threadsError,
  type ThreadsEndpoints,
  type ThreadsOptions,
} from "./threads";

const facebookStubAdapter: PlatformAdapter = {
  platform: "FACEBOOK",
  getAuthUrl() {
    throw new NotImplementedError("Facebook");
  },
  async connect() {
    throw new NotImplementedError("Facebook");
  },
  async publish() {
    throw new NotImplementedError("Facebook");
  },
  async status() {
    return "unknown";
  },
};

const registry: Record<Platform, PlatformAdapter> = {
  YOUTUBE: youtubeAdapter,
  INSTAGRAM: instagramAdapter,
  TIKTOK: tiktokAdapter,
  THREADS: threadsAdapter,
  FACEBOOK: facebookStubAdapter,
};

export function registerAdapter(adapter: PlatformAdapter) {
  registry[adapter.platform] = adapter;
}

export function getAdapter(platform: Platform): PlatformAdapter {
  const adapter = registry[platform];
  if (!adapter) throw new Error(`No adapter registered for ${platform}`);
  return adapter;
}
