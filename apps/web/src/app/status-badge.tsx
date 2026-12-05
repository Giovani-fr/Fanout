import type { TargetView } from "@/lib/post-view";

export const PLATFORM_LABEL: Record<TargetView["platform"], string> = {
  YOUTUBE: "YouTube",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  THREADS: "Threads",
  FACEBOOK: "Facebook",
};

const COLORS: Record<TargetView["status"], string> = {
  PENDING: "#8a6d00",
  UPLOADING: "#0b5cad",
  PUBLISHED: "#1a7f37",
  ERROR: "#b3261e",
};

export function statusText(t: TargetView, scheduledAt: string | null): string {
  if (t.status === "PENDING") {
    return scheduledAt && new Date(scheduledAt) > new Date() ? `Scheduled for ${new Date(scheduledAt).toLocaleString()}` : "Pending";
  }
  if (t.status === "UPLOADING") return `Uploading ${t.progress}%`;
  if (t.status === "PUBLISHED") return "Published";
  return "Error";
}

export function StatusBadge({ target, scheduledAt }: { target: TargetView; scheduledAt: string | null }) {
  return (
    <span style={{ color: COLORS[target.status], fontWeight: 600 }}>
      {PLATFORM_LABEL[target.platform]}: {statusText(target, scheduledAt)}
    </span>
  );
}
