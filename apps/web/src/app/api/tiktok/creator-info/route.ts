import { NextResponse, type NextRequest } from "next/server";
import { loadTikTokCreatorInfo } from "@/lib/tiktok-creator-info";

export const dynamic = "force-dynamic";

/** Queries TikTok creator_info for the New Post screen (refreshing the token if near expiry). */
export async function GET(req: NextRequest) {
  const accountId = req.nextUrl.searchParams.get("accountId")?.trim() || undefined;
  const res = await loadTikTokCreatorInfo(accountId);
  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, ...(res.reauthRequired ? { reauthRequired: true } : {}) },
      { status: res.status },
    );
  }
  return NextResponse.json(res.info);
}
