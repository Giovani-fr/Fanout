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

const utf8Encoder = new TextEncoder();

/** Returns the UTF-8 byte length of a string (works identically in Node and browsers). */
export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/** Splits text into whole grapheme clusters (or Unicode code points) so emojis and surrogate pairs are never split. */
function splitGraphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(seg.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/**
 * Truncates text so both UTF-8 byte length and Unicode code point count stay <= maxBytes.
 * Never splits UTF-16 surrogate pairs or grapheme clusters (emojis), preserves word boundaries
 * whenever possible, and appends "…" (3 UTF-8 bytes) when text is shortened.
 */
export function truncateBytes(text: string, maxBytes: number): string {
  const t = text.trim();
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(t) <= maxBytes && Array.from(t).length <= maxBytes) return t;
  const ellipsis = "…";
  const ellipsisBytes = utf8ByteLength(ellipsis); // 3 bytes in UTF-8
  if (maxBytes < ellipsisBytes) return "";

  const limit = maxBytes - ellipsisBytes;
  const units = splitGraphemes(t);
  let usedBytes = 0;
  let usedCodePoints = 0;
  let end = 0;

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const uBytes = utf8ByteLength(u);
    const uPoints = Array.from(u).length;
    if (usedBytes + uBytes > limit || usedCodePoints + uPoints > maxBytes - 1) break;
    usedBytes += uBytes;
    usedCodePoints += uPoints;
    end = i + 1;
  }

  let cut = units.slice(0, end).join("");
  const nextUnit = units[end];

  // If the cut landed inside a word, backtrack to the last whitespace so words stay intact.
  if (cut.length > 0 && nextUnit !== undefined && !/\s/.test(nextUnit) && !/\s$/.test(cut)) {
    const lastSpaceMatch = cut.match(/^([\s\S]*)\s+\S+$/);
    if (lastSpaceMatch) {
      const candidate = lastSpaceMatch[1].trimEnd();
      if (candidate.length > 0 && utf8ByteLength(candidate) >= limit * 0.5) {
        cut = candidate;
      }
    }
  }

  cut = cut.trimEnd();
  if (!cut) return "";
  return `${cut}${ellipsis}`;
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

/** Same as withHashtags, enforcing a UTF-8 byte and code-point ceiling over the full block (body + hashtags). */
function withHashtagsBytes(body: string, tags: string[], maxBytes: number): string {
  const line = formatHashtags(tags);
  if (!line) return truncateBytes(body, maxBytes);
  const trimmed = body.trim();
  if (!trimmed) return truncateBytes(line, maxBytes);
  const separator = "\n\n";
  const lineBytes = utf8ByteLength(line);
  const sepBytes = utf8ByteLength(separator);
  const budget = maxBytes - lineBytes - sepBytes;
  if (budget < 4) return truncateBytes(line, maxBytes);
  const truncatedBody = truncateBytes(trimmed, budget);
  if (!truncatedBody) return truncateBytes(line, maxBytes);
  return truncateBytes(`${truncatedBody}${separator}${line}`, maxBytes);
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
