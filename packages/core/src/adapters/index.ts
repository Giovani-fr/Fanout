import type { Platform } from "@prisma/client";
import { instagramAdapter, tiktokAdapter } from "./stubs";
import type { PlatformAdapter } from "./types";

export * from "./types";

const registry: Partial<Record<Platform, PlatformAdapter>> = {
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
