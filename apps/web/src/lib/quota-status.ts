import { lastPacificMidnight, nextPacificMidnight, prisma } from "@fanout/core";

export type QuotaStatus = { used: number; limit: number; resetsAt: string };

/**
 * Estimate of YouTube's videos.insert bucket (1 unit and 100 calls/day by default).
 * Counts uploads Fanout finished or has in flight since the last midnight Pacific Time.
 * It cannot see uploads made by other tools with the same Google project.
 */
export async function youtubeQuotaStatus(now = new Date()): Promise<QuotaStatus> {
  const since = lastPacificMidnight(now);
  const used = await prisma.postTarget.count({
    where: {
      platform: "YOUTUBE",
      OR: [{ status: "PUBLISHED", publishedAt: { gte: since } }, { status: "UPLOADING" }],
    },
  });
  const limit = Number(process.env.YOUTUBE_DAILY_UPLOADS ?? 100);
  return { used, limit: Number.isFinite(limit) && limit > 0 ? limit : 100, resetsAt: nextPacificMidnight(now).toISOString() };
}
