import type { TargetView } from "@/lib/post-view";

export const PLATFORM_LABEL: Record<TargetView["platform"], string> = {
  YOUTUBE: "YouTube",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  THREADS: "Threads",
  FACEBOOK: "Facebook",
};

const STATUS_CLASS: Record<TargetView["status"], string> = {
  PENDING: "badge badge-pending",
  UPLOADING: "badge badge-uploading",
  PUBLISHED: "badge badge-published",
  ERROR: "badge badge-error",
};

export function statusText(t: TargetView, scheduledAt: string | null): string {
  if (t.status === "PENDING") {
    return scheduledAt && new Date(scheduledAt) > new Date() ? `Scheduled for ${new Date(scheduledAt).toLocaleString()}` : "Pending";
  }
  if (t.status === "UPLOADING") return `Uploading ${t.progress}%`;
  if (t.status === "PUBLISHED") return "Published";
  return "Error";
}

export function StatusBadge({
  target,
  scheduledAt,
  showPlatform = true,
}: {
  target: TargetView;
  scheduledAt: string | null;
  showPlatform?: boolean;
}) {
  return (
    <span className={STATUS_CLASS[target.status]}>
      <span className="badge-dot" aria-hidden="true" />
      {showPlatform ? `${PLATFORM_LABEL[target.platform]}: ${statusText(target, scheduledAt)}` : statusText(target, scheduledAt)}
    </span>
  );
}
