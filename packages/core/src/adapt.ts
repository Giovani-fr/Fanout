// Rule-based text adaptation (free, no AI). Pure functions, easy to test.

export interface BaseText {
  title: string;
  description: string;
  /** Free text such as "#recipe, quick  #dinner": parsed by parseHashtags. */
  hashtags: string[];
}

export type Privacy = "private" | "unlisted" | "public";

export interface YouTubeVersion {
  title: string;
  description: string;
  tags: string[];
  hashtags: string[];
  privacy: Privacy;
}
export interface CaptionVersion {
  caption: string;
  hashtags: string[];
}
export interface Versions {
  YOUTUBE: YouTubeVersion;
  INSTAGRAM: CaptionVersion;
  TIKTOK: CaptionVersion;
  THREADS: CaptionVersion;
  FACEBOOK: CaptionVersion;
}

/**
 * Per-platform limits. YouTube values are the long-standing documented ones (the docs page for
 * videos.insert does not restate them). Threads enforces 500 chars / UTF-8 bytes (emojis count in UTF-8).
 * Meta's Facebook video_reels docs do not state an explicit caption limit; 2200 is a conservative ceiling.
 */
export const LIMITS = {
  youtube: { title: 100, descriptionBytes: 5000, tagsChars: 480, hashtags: 15 },
  instagram: { caption: 2200, hashtags: 30 },
  tiktok: { caption: 2200, hashtags: 10, softCaption: 150 },
  threads: { caption: 500, hashtags: 5 },
  facebook: { caption: 2200, hashtags: 10 },
} as const;

/** "#Recipe, quick  #dinner" -> ["Recipe", "quick", "dinner"]. Unique, no "#", letters/digits/underscore only. */
export function parseHashtags(input: string | string[]): string[] {
  const raw = Array.isArray(input) ? input : input.split(/[\s,]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const tag = item.replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
    const key = tag.toLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

export const formatHashtags = (tags: string[]) => tags.map((t) => `#${t}`).join(" ");

/** Cuts at a word boundary and adds an ellipsis when something was removed. */
export function truncate(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(0, max - 1));
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

export function truncateBytes(text: string, maxBytes: number): string {
  const t = text.trim();
  const enc = new TextEncoder();
  if (enc.encode(t).length <= maxBytes) return t;
  if (maxBytes < 3) return "";
  // Iterate whole Unicode code points so multi-byte emojis are never split mid-surrogate.
  const chars = Array.from(t);
  while (chars.length > 0 && enc.encode(chars.join("")).length > maxBytes - 3) {
    chars.pop();
  }
  return `${chars.join("").trimEnd()}…`;
}

const STOPWORDS = new Set(["with", "from", "that", "this", "your", "have", "para", "como", "com", "uma", "dos", "das"]);

function keywordsFrom(text: string, max: number): string[] {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, max);
}

/** Tags are limited by total size (commas and quotes for multi-word tags count). */
function buildTags(candidates: string[], budget: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (const tag of candidates) {
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + 1;
    if (used + cost > budget) break;
    if (!out.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      out.push(tag);
      used += cost;
    }
  }
  return out;
}

/** Text + hashtags at the end, shrinking the text so the hashtags always fit. */
function withHashtags(body: string, tags: string[], max: number): string {
  const line = formatHashtags(tags);
  if (!line) return truncate(body, max);
  const budget = max - line.length - 2;
  if (budget <= 0) return truncate(line, max);
  return body.trim() ? `${truncate(body, budget)}\n\n${line}` : line;
}

/** Same as withHashtags, enforcing a UTF-8 byte ceiling (also guarantees UTF-16 length <= maxBytes). */
function withHashtagsBytes(body: string, tags: string[], maxBytes: number): string {
  const enc = new TextEncoder();
  const line = formatHashtags(tags);
  if (!line) return truncateBytes(body, maxBytes);
  const lineBytes = enc.encode(line).length;
  const budget = maxBytes - lineBytes - 2;
  if (budget <= 0) return truncateBytes(line, maxBytes);
  const trimmed = body.trim();
  return trimmed ? `${truncateBytes(trimmed, budget)}\n\n${line}` : truncateBytes(line, maxBytes);
}

export function adaptWithTemplates(base: BaseText, defaultPrivacy: Privacy = "private"): Versions {
  const title = base.title.trim();
  const description = base.description.trim();
  const hashtags = parseHashtags(base.hashtags);

  const ytHashtags = hashtags.slice(0, LIMITS.youtube.hashtags);
  const ytDescription = truncateBytes(
    [description, formatHashtags(ytHashtags)].filter(Boolean).join("\n\n"),
    LIMITS.youtube.descriptionBytes,
  );

  const captionBody = [title, description].filter(Boolean).join("\n\n");
  const shortBody = [title, description.split(/(?<=[.!?])\s/)[0]].filter(Boolean).join(" — ");

  return {
    YOUTUBE: {
      title: truncate(title, LIMITS.youtube.title),
      description: ytDescription,
      tags: buildTags([...hashtags, ...keywordsFrom(title, 5)], LIMITS.youtube.tagsChars),
      hashtags: ytHashtags,
      privacy: defaultPrivacy,
    },
    INSTAGRAM: {
      caption: withHashtags(captionBody, hashtags.slice(0, LIMITS.instagram.hashtags), LIMITS.instagram.caption),
      hashtags: hashtags.slice(0, LIMITS.instagram.hashtags),
    },
    TIKTOK: {
      // Short on purpose: TikTok captions read best when brief.
      caption: withHashtags(shortBody, hashtags.slice(0, LIMITS.tiktok.hashtags), LIMITS.tiktok.softCaption),
      hashtags: hashtags.slice(0, LIMITS.tiktok.hashtags),
    },
    THREADS: {
      caption: withHashtagsBytes(captionBody, hashtags.slice(0, LIMITS.threads.hashtags), LIMITS.threads.caption),
      hashtags: hashtags.slice(0, LIMITS.threads.hashtags),
    },
    FACEBOOK: {
      caption: withHashtags(captionBody, hashtags.slice(0, LIMITS.facebook.hashtags), LIMITS.facebook.caption),
      hashtags: hashtags.slice(0, LIMITS.facebook.hashtags),
    },
  };
}

/**
 * Enforces every platform limit on text that did not come from our templates (AI output, user edits).
 * Never trusts the source: the result always respects LIMITS.
 */
export function clampVersions(input: Partial<Record<keyof Versions, Record<string, unknown>>>, privacy: Privacy): Versions {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const tags = (v: unknown) => parseHashtags(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const yt = input.YOUTUBE ?? {};
  const ig = input.INSTAGRAM ?? {};
  const tt = input.TIKTOK ?? {};
  const th = input.THREADS ?? {};
  const fb = input.FACEBOOK ?? {};

  const ytHashtags = tags(yt.hashtags).slice(0, LIMITS.youtube.hashtags);
  const igHashtags = tags(ig.hashtags).slice(0, LIMITS.instagram.hashtags);
  const ttHashtags = tags(tt.hashtags).slice(0, LIMITS.tiktok.hashtags);
  const thHashtags = tags(th.hashtags).slice(0, LIMITS.threads.hashtags);
  const fbHashtags = tags(fb.hashtags).slice(0, LIMITS.facebook.hashtags);
  const rawTags = Array.isArray(yt.tags) ? yt.tags.filter((x): x is string => typeof x === "string").map((t) => t.trim()) : [];

  return {
    YOUTUBE: {
      title: truncate(str(yt.title), LIMITS.youtube.title),
      description: truncateBytes(str(yt.description).trim(), LIMITS.youtube.descriptionBytes),
      tags: buildTags(rawTags.filter(Boolean), LIMITS.youtube.tagsChars),
      hashtags: ytHashtags,
      privacy,
    },
    INSTAGRAM: { caption: truncate(str(ig.caption), LIMITS.instagram.caption), hashtags: igHashtags },
    TIKTOK: { caption: truncate(str(tt.caption), LIMITS.tiktok.caption), hashtags: ttHashtags },
    THREADS: { caption: truncateBytes(str(th.caption).trim(), LIMITS.threads.caption), hashtags: thHashtags },
    FACEBOOK: { caption: truncate(str(fb.caption), LIMITS.facebook.caption), hashtags: fbHashtags },
  };
}
