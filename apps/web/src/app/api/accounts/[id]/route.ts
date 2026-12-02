import { NextResponse } from "next/server";
import { decrypt, prisma, revokeYouTubeToken, tiktokAdapter } from "@fanout/core";

export const dynamic = "force-dynamic";

/** Disconnect: revoke the token at the platform (best effort) and delete it locally. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const account = await prisma.platformAccount.findUnique({ where: { id } });
  if (!account) return NextResponse.json({ error: "Account not found." }, { status: 404 });

  if (account.platform === "YOUTUBE" && account.refreshTokenEnc) {
    await revokeYouTubeToken(decrypt(account.refreshTokenEnc)).catch(() => undefined);
  }
  if (account.platform === "TIKTOK") {
    const tokenEnc = account.accessTokenEnc ?? account.refreshTokenEnc;
    if (tokenEnc) {
      await tiktokAdapter.revoke(decrypt(tokenEnc)).catch(() => undefined);
    }
  }
  await prisma.platformAccount.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
