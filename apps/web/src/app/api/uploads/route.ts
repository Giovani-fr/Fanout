import { NextResponse } from "next/server";
import { prisma } from "@fanout/core";
import { createPartFile, maxUploadBytes } from "@/lib/upload-store";

export const dynamic = "force-dynamic";

/** Starts a resumable upload. Body: { filename, mimeType, size }. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const filename = typeof body?.filename === "string" ? body.filename.slice(0, 200) : "";
  const mimeType = typeof body?.mimeType === "string" ? body.mimeType : "";
  const size = Number(body?.size);

  if (!filename || !Number.isInteger(size) || size <= 0) {
    return NextResponse.json({ error: "filename and size are required." }, { status: 400 });
  }
  if (!mimeType.startsWith("video/")) {
    return NextResponse.json({ error: "Only video files are accepted." }, { status: 415 });
  }
  if (size > maxUploadBytes()) {
    return NextResponse.json(
      { error: `File is larger than the limit of ${process.env.MAX_UPLOAD_MB ?? 2048} MB.` },
      { status: 413 },
    );
  }

  const upload = await prisma.upload.create({ data: { filename, mimeType, size: BigInt(size), tmpPath: "" } });
  const tmpPath = await createPartFile(upload.id);
  await prisma.upload.update({ where: { id: upload.id }, data: { tmpPath } });
  return NextResponse.json({ id: upload.id, receivedBytes: 0 }, { status: 201 });
}
