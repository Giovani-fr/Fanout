import { NextResponse } from "next/server";
import { z } from "zod";
import { adaptWithAI, adaptWithTemplates, isAiEnabled, parseHashtags } from "@fanout/core";
import { defaultPrivacy } from "@/lib/config";

export const dynamic = "force-dynamic";

const schema = z.object({
  title: z.string().trim().min(1, "Title is required.").max(300),
  description: z.string().max(10000).default(""),
  hashtags: z.string().max(1000).default(""),
  // The user can switch AI off per request; it only works when ANTHROPIC_API_KEY is set.
  useAi: z.boolean().default(true),
});

/**
 * Generates per-platform versions from the base text.
 * Templates by default; AI when enabled. If the AI call fails, templates still answer.
 */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const { title, description, hashtags, useAi } = parsed.data;
  const base = { title, description, hashtags: parseHashtags(hashtags) };
  const privacy = defaultPrivacy();

  if (useAi && isAiEnabled()) {
    try {
      return NextResponse.json({ mode: "ai", versions: await adaptWithAI(base, privacy) });
    } catch (e) {
      // Log details server-side only; the client gets a short, safe message.
      console.error("[adapt] AI failed, using templates:", e instanceof Error ? e.message : e);
      return NextResponse.json({
        mode: "templates",
        notice: "The AI rewrite failed, so templates were used instead.",
        versions: adaptWithTemplates(base, privacy),
      });
    }
  }
  return NextResponse.json({ mode: "templates", versions: adaptWithTemplates(base, privacy) });
}
