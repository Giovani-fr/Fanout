import { test } from "node:test";
import assert from "node:assert/strict";
import { adaptWithTemplates, clampVersions, LIMITS, parseHashtags, truncate, truncateBytes } from "./adapt";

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
  assert.ok(v.THREADS.caption.length <= LIMITS.threads.caption);
  assert.ok(new TextEncoder().encode(v.THREADS.caption).length <= LIMITS.threads.caption);
  assert.ok(v.THREADS.hashtags.length <= LIMITS.threads.hashtags);
  assert.ok(v.FACEBOOK.caption.length <= LIMITS.facebook.caption);
  assert.ok(v.FACEBOOK.hashtags.length <= LIMITS.facebook.hashtags);
});

test("hashtags go at the end of captions and the default privacy is kept", () => {
  const v = adaptWithTemplates({ title: "Pasta recipe", description: "Quick and easy.", hashtags: ["food", "pasta"] }, "private");
  assert.ok(v.INSTAGRAM.caption.endsWith("#food #pasta"));
  assert.ok(v.TIKTOK.caption.endsWith("#food #pasta"));
  assert.ok(v.THREADS.caption.endsWith("#food #pasta"));
  assert.ok(v.FACEBOOK.caption.endsWith("#food #pasta"));
  assert.ok(v.YOUTUBE.description.endsWith("#food #pasta"));
  assert.equal(v.YOUTUBE.privacy, "private");
  assert.ok(v.YOUTUBE.tags.includes("food"));
});

test("Threads caption respects 500 UTF-8 bytes even with multi-byte emojis", () => {
  const emojis = "🔥".repeat(200); // 200 emojis = 400 UTF-16 code units, 800 UTF-8 bytes
  const v = adaptWithTemplates({ title: emojis, description: emojis, hashtags: ["a", "b", "c", "d", "e", "f"] });
  const bytes = Buffer.byteLength(v.THREADS.caption, "utf8");
  const codePoints = [...v.THREADS.caption].length;
  assert.ok(bytes <= LIMITS.threads.caption, `expected <= 500 UTF-8 bytes, got ${bytes}`);
  assert.ok(codePoints <= LIMITS.threads.caption, `expected <= 500 code points, got ${codePoints}`);
  assert.equal(v.THREADS.hashtags.length, LIMITS.threads.hashtags);
  assert.ok(!/[\uD800-\uDFFF]/.test(v.THREADS.caption.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), "no lone surrogate");
});

test("Threads caption with long Portuguese text (accents + emojis + hashtags) stays <= 500 bytes and code points with intact words", () => {
  const title = "Automação de produção e organização prática no dia a dia ✨🚀";
  const description = [
    "Neste vídeo mostramos como estruturar uma operação enxuta com revisão de processos, medição contínua e padrões claros de comunicação entre equipes.",
    "Quando cada etapa tem critérios objetivos, a execução fica mais previsível, o retrabalho cai e sobra atenção para decisões estratégicas 💡⚙️.",
    "Também compartilhamos exemplos práticos de organização de filas, verificação de qualidade, alertas rápidos e documentação acessível para toda a equipe 📊✅.",
    "Salve esta publicação para revisar com calma e compartilhe com quem está modernizando rotinas técnicas e operacionais neste mês! 🔥🌟",
  ].join(" ");
  const hashtags = ["automação", "produção", "organização", "eficiência", "tecnologia", "extraTag"];

  const v = adaptWithTemplates({ title, description, hashtags });
  const caption = v.THREADS.caption;
  const bytes = Buffer.byteLength(caption, "utf8");
  const codePoints = [...caption].length;

  assert.ok(bytes <= LIMITS.threads.caption, `expected <= 500 UTF-8 bytes, got ${bytes}`);
  assert.ok(codePoints <= LIMITS.threads.caption, `expected <= 500 code points, got ${codePoints}`);
  assert.equal(v.THREADS.hashtags.length, LIMITS.threads.hashtags);
  assert.ok(caption.endsWith("#automação #produção #organização #eficiência #tecnologia"), "keeps up to 5 hashtags at the end");
  assert.ok(!/[\uD800-\uDFFF]/.test(caption.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), "never splits surrogate pairs");

  // Body before the hashtags block must end with "…" on a clean word boundary (not mid-word).
  const bodyPart = caption.split("\n\n").slice(0, -1).join("\n\n");
  assert.ok(bodyPart.endsWith("…"), "truncated body ends with ellipsis");
  const lastToken = bodyPart.slice(0, -1).split(/\s+/).pop() ?? "";
  assert.ok(
    `${title}\n\n${description}`.split(/\s+/).includes(lastToken),
    `expected whole word before ellipsis, got "${lastToken}"`,
  );
});

test("truncateBytes preserves word boundaries and never breaks multi-byte emojis or accents", () => {
  const sample = "Descrição técnica com acentuação ótima e foguete 🚀 para validar o corte exato sem quebrar palavras";
  const out = truncateBytes(sample, 60);
  assert.ok(Buffer.byteLength(out, "utf8") <= 60);
  assert.ok([...out].length <= 60);
  assert.ok(out.endsWith("…"));
  assert.ok(!/[\uD800-\uDFFF]/.test(out.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")));
  const lastWord = out.slice(0, -1).split(/\s+/).pop() ?? "";
  assert.ok(sample.split(/\s+/).includes(lastWord), `expected intact word before ellipsis, got "${lastWord}"`);
});

test("clampVersions keeps Threads under 500 UTF-8 bytes and code points for Portuguese AI output", () => {
  const longPt = "Revisão completa de estratégias de organização, medição e melhoria contínua com exemplos práticos e resultados reais 🚀✨ ".repeat(8);
  const v = clampVersions({ THREADS: { caption: longPt, hashtags: ["gestão", "rotina", "ação", "foco", "dados", "extra"] } }, "public");
  assert.ok(Buffer.byteLength(v.THREADS.caption, "utf8") <= LIMITS.threads.caption);
  assert.ok([...v.THREADS.caption].length <= LIMITS.threads.caption);
  assert.equal(v.THREADS.hashtags.length, LIMITS.threads.hashtags);
  assert.ok(v.THREADS.caption.endsWith("…"));
});

test("works with an empty description and no hashtags", () => {
  const v = adaptWithTemplates({ title: "Only a title", description: "", hashtags: [] });
  assert.equal(v.INSTAGRAM.caption, "Only a title");
  assert.equal(v.YOUTUBE.description, "");
});

test("clampVersions enforces limits on untrusted input", () => {
  const v = clampVersions(
    {
      YOUTUBE: { title: "t".repeat(300), description: "d".repeat(9000), tags: ["a".repeat(600), "ok"], hashtags: Array.from({ length: 40 }, (_, i) => `h${i}`) },
      INSTAGRAM: { caption: "c".repeat(5000), hashtags: ["#x", "y"] },
      TIKTOK: { caption: 123 as unknown as string, hashtags: "nope" as unknown as string[] },
      THREADS: { caption: "🚀".repeat(200), hashtags: ["t1", "t2", "t3", "t4", "t5", "t6"] },
      FACEBOOK: { caption: "f".repeat(3000), hashtags: Array.from({ length: 20 }, (_, i) => `f${i}`) },
    },
    "unlisted",
  );
  assert.ok(v.YOUTUBE.title.length <= 100);
  assert.ok(new TextEncoder().encode(v.YOUTUBE.description).length <= 5000);
  assert.ok(v.YOUTUBE.hashtags.length <= 15);
  assert.equal(v.YOUTUBE.privacy, "unlisted");
  assert.ok(v.YOUTUBE.tags.join(",").length <= 500);
  assert.ok(v.INSTAGRAM.caption.length <= 2200);
  assert.deepEqual(v.INSTAGRAM.hashtags, ["x", "y"]);
  assert.equal(v.TIKTOK.caption, "");
  assert.deepEqual(v.TIKTOK.hashtags, []);
  assert.ok(new TextEncoder().encode(v.THREADS.caption).length <= LIMITS.threads.caption);
  assert.equal(v.THREADS.hashtags.length, LIMITS.threads.hashtags);
  assert.ok(v.FACEBOOK.caption.length <= LIMITS.facebook.caption);
  assert.equal(v.FACEBOOK.hashtags.length, LIMITS.facebook.hashtags);
});
