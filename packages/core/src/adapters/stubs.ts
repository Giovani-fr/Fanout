import type { Platform } from "@prisma/client";
import { NotImplementedError, type PlatformAdapter } from "./types";

function stub(platform: Platform, label: string): PlatformAdapter {
  const fail = (): never => {
    throw new NotImplementedError(label);
  };
  return { platform, getAuthUrl: fail, connect: fail, publish: fail, status: fail };
}

// Interface ready, implementation planned for later phases.
export const instagramAdapter = stub("INSTAGRAM", "Instagram");
export const tiktokAdapter = stub("TIKTOK", "TikTok");
