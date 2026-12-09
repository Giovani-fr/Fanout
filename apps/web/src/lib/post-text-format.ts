import { adaptWithTemplates, formatHashtags, parseHashtags } from "@fanout/core/adapt";

export type Platform = "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS" | "FACEBOOK";

export const ALL_PLATFORMS: readonly Platform[] = [
  "YOUTUBE",
  "INSTAGRAM",
  "TIKTOK",
  "THREADS",
  "FACEBOOK",
];

export type SuggestedTextView = {
  platform: Platform;
  textPreview: string;
};

const asString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
    : [];

export function formatYouTubePreview(fields: { title?: string; description?: string; tags?: string[] }): string {
  const parts: string[] = [];
  const title = fields.title?.trim() ?? "";
  const description = fields.description?.trim() ?? "";
  const tags = (fields.tags ?? []).map((t) => t.trim()).filter(Boolean);

  if (title) parts.push(title);
  if (description) parts.push(description);
  if (tags.length > 0) parts.push(`Tags: ${tags.join(", ")}`);
  return parts.join("\n\n");
}

export function formatTargetPreview(platform: Platform, fields: Record<string, unknown>): string {
  if (platform === "YOUTUBE") {
    return formatYouTubePreview({
      title: asString(fields.title),
      description: asString(fields.description),
      tags: asStringArray(fields.tags),
    });
  }
  if (platform === "FACEBOOK") {
    const title = asString(fields.title);
    const caption = asString(fields.caption);
    return [title, caption].filter(Boolean).join("\n\n");
  }
  return asString(fields.caption);
}

export function formatBaseText(base: { title: string; description: string; hashtags: string[] }): string {
  const title = base.title.trim();
  const description = base.description.trim();
  const tagLine = formatHashtags(parseHashtags(base.hashtags));
  return [title, description, tagLine].filter(Boolean).join("\n\n");
}

export function buildSuggestions(
  base: { title: string; description: string; hashtags: string[] },
  selectedPlatforms: Iterable<Platform>,
): SuggestedTextView[] {
  const selected = new Set(selectedPlatforms);
  const missing = ALL_PLATFORMS.filter((platform) => !selected.has(platform));
  if (missing.length === 0) return [];

  const versions = adaptWithTemplates(base);
  return missing.map((platform) => ({
    platform,
    textPreview:
      platform === "YOUTUBE"
        ? formatYouTubePreview(versions.YOUTUBE)
        : versions[platform].caption,
  }));
}
