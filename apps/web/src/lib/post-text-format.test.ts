import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSuggestions, formatBaseText, formatTargetPreview } from "./post-text-format";

test("formatTargetPreview builds YouTube title, description, and tags", () => {
  const preview = formatTargetPreview("YOUTUBE", {
    title: "Quick pasta",
    description: "Three ingredients in ten minutes.",
    tags: ["pasta", "dinner"],
  });
  assert.equal(preview, "Quick pasta\n\nThree ingredients in ten minutes.\n\nTags: pasta, dinner");
});

test("formatTargetPreview uses caption for Instagram, Threads, and TikTok", () => {
  assert.equal(formatTargetPreview("INSTAGRAM", { caption: "IG text #food" }), "IG text #food");
  assert.equal(formatTargetPreview("THREADS", { caption: "Threads text" }), "Threads text");
  assert.equal(formatTargetPreview("TIKTOK", { caption: "Short hook #quick" }), "Short hook #quick");
});

test("formatTargetPreview includes optional Facebook video title when present", () => {
  assert.equal(formatTargetPreview("FACEBOOK", { format: "reel", caption: "Reel caption" }), "Reel caption");
  assert.equal(
    formatTargetPreview("FACEBOOK", { format: "video", title: "Full tutorial", caption: "Video caption" }),
    "Full tutorial\n\nVideo caption",
  );
});

test("formatBaseText joins title, description, and formatted hashtags", () => {
  assert.equal(
    formatBaseText({
      title: "Quick pasta",
      description: "Three ingredients.",
      hashtags: ["pasta", "#dinner"],
    }),
    "Quick pasta\n\nThree ingredients.\n\n#pasta #dinner",
  );
});

test("buildSuggestions returns template previews only for unselected platforms", () => {
  const suggestions = buildSuggestions(
    { title: "Quick pasta", description: "Ready in ten minutes.", hashtags: ["pasta", "quick"] },
    ["YOUTUBE", "INSTAGRAM", "THREADS", "FACEBOOK"],
  );
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.platform, "TIKTOK");
  assert.match(suggestions[0]?.textPreview ?? "", /Quick pasta/);
  assert.match(suggestions[0]?.textPreview ?? "", /#pasta/);
});

test("buildSuggestions returns empty list when all platforms are selected", () => {
  const suggestions = buildSuggestions(
    { title: "Quick pasta", description: "", hashtags: [] },
    ["YOUTUBE", "INSTAGRAM", "TIKTOK", "THREADS", "FACEBOOK"],
  );
  assert.deepEqual(suggestions, []);
});
