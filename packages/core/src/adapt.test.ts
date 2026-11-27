import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptWithTemplates, LIMITS, parseHashtags, truncate } from "./adapt";

test("parseHashtags cleans, dedupes and drops the #", () => {
  assert.deepEqual(parseHashtags("#Recipe, quick  #dinner #recipe !!"), ["Recipe", "quick", "dinner"]);
  assert.deepEqual(parseHashtags(["#a", "a", "b-c"]), ["a", "bc"]);
  assert.deepEqual(parseHashtags(""), []);
});

test("truncate respects the limit and cuts at a word", () => {
  const out = truncate("one two three four five six", 15);
  assert.ok(out.length <= 15);
  assert.ok(out.endsWith("…"));
  assert.equal(truncate("short", 15), "short");
});

test("each platform respects its limits", () => {
  const v = adaptWithTemplates({
    title: "Easy weeknight pasta recipe with garlic and lemon that everyone loves to cook at home every single day of the week",
    description: "Step by step. ".repeat(600),
    hashtags: Array.from({ length: 40 }, (_, i) => `tag${i}`),
  });
  assert.ok(v.YOUTUBE.title.length <= LIMITS.youtube.title);
  assert.ok(new TextEncoder().encode(v.YOUTUBE.description).length <= LIMITS.youtube.descriptionBytes);
  assert.ok(v.YOUTUBE.hashtags.length <= LIMITS.youtube.hashtags);
  assert.ok(v.YOUTUBE.tags.join(",").length <= 500);
  assert.ok(v.INSTAGRAM.caption.length <= LIMITS.instagram.caption);
  assert.ok(v.TIKTOK.caption.length <= LIMITS.tiktok.softCaption);
});

test("hashtags go at the end of captions and the default privacy is kept", () => {
  const v = adaptWithTemplates({ title: "Pasta recipe", description: "Quick and easy.", hashtags: ["food", "pasta"] }, "private");
  assert.ok(v.INSTAGRAM.caption.endsWith("#food #pasta"));
  assert.ok(v.TIKTOK.caption.endsWith("#food #pasta"));
  assert.ok(v.YOUTUBE.description.endsWith("#food #pasta"));
  assert.equal(v.YOUTUBE.privacy, "private");
  assert.ok(v.YOUTUBE.tags.includes("food"));
});

test("works with an empty description and no hashtags", () => {
  const v = adaptWithTemplates({ title: "Only a title", description: "", hashtags: [] });
  assert.equal(v.INSTAGRAM.caption, "Only a title");
  assert.equal(v.YOUTUBE.description, "");
});
