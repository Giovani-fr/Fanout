import { NextResponse } from "next/server";
import { z } from "zod";
import { adaptWithTemplates, parseHashtags } from "@fanout/core";
import { defaultPrivacy } from "@/lib/config";

export const dynamic = "force-dynamic";

const schema = z.object({
  title: z.string().trim().min(1, "Title is required.").max(300),
  description: z.string().max(10000).default(""),
  hashtags: z.string().max(1000).default(""),
});

/** Generates per-platform versions from the base text. */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input." }, { status: 400 });
  }
  const { title, description, hashtags } = parsed.data;
  const versions = adaptWithTemplates({ title, description, hashtags: parseHashtags(hashtags) }, defaultPrivacy());
  return NextResponse.json({ mode: "templates", versions });
}
