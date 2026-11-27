import type { Privacy } from "@fanout/core/adapt";

export function defaultPrivacy(): Privacy {
  const v = process.env.YOUTUBE_DEFAULT_PRIVACY;
  return v === "public" || v === "unlisted" ? v : "private";
}

export type CleanupPolicyName = "NOW" | "AFTER_DAYS" | "NEVER";

export function defaultCleanup(): { policy: CleanupPolicyName; days: number } {
  const p = (process.env.CLEANUP_POLICY ?? "after_days").toUpperCase();
  const policy: CleanupPolicyName = p === "NOW" || p === "NEVER" ? p : "AFTER_DAYS";
  const days = Number(process.env.CLEANUP_AFTER_DAYS ?? 7);
  return { policy, days: Number.isFinite(days) && days > 0 ? Math.floor(days) : 7 };
}
