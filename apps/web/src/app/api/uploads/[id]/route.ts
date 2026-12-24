import { NextResponse } from "next/server";
import { prisma } from "@fanout/core";
import {
  CHUNK_MAX_BYTES,
  extensionFor,
  fileSize,
  finalizeUpload,
  parseContentRange,
  writeChunk,
} from "@/lib/upload-store";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Resume point: how many bytes the server already has. */
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const upload = await prisma.upload.findUnique({ where: { id } });
  if (!upload) return NextResponse.json({ error: "Upload not found." }, { status: 404 });
  return NextResponse.json({
    id,
    status: upload.status,
    size: Number(upload.size),
    receivedBytes: Number(upload.receivedBytes),
  });
}

/** Receives one chunk. Header: Content-Range: bytes START-END/TOTAL. */
export async function PUT(req: Request, { params }: Ctx) {
  const { id } = await params;
  const upload = await prisma.upload.findUnique({ where: { id } });
  if (!upload) return NextResponse.json({ error: "Upload not found." }, { status: 404 });
  if (upload.status !== "RECEIVING") {
    return NextResponse.json({ error: "This upload is already finished." }, { status: 409 });
  }

  const range = parseContentRange(req.headers.get("content-range"));
  const size = Number(upload.size);
  if (!range || range.total !== size) {
    return NextResponse.json({ error: "Invalid Content-Range header." }, { status: 400 });
  }

  const received = Number(upload.receivedBytes);
  // Chunks must be contiguous; on mismatch the client resumes from receivedBytes.
  if (range.start !== received) {
    return NextResponse.json({ error: "Unexpected offset.", receivedBytes: received }, { status: 409 });
  }

  const expected = range.end - range.start + 1;
  if (expected > CHUNK_MAX_BYTES) {
    return NextResponse.json({ error: "Chunk too large." }, { status: 413 });
  }

  let written: number;
  try {
    written = await writeChunk(upload.tmpPath, range.start, req.body, expected);
  } catch {
    // Connection dropped mid-chunk: report the real size on disk so the client can resume.
    const onDisk = await fileSize(upload.tmpPath).catch(() => received);
    return NextResponse.json({ error: "Chunk interrupted.", receivedBytes: Math.min(onDisk, received) }, { status: 409 });
  }
  if (written !== expected) {
    return NextResponse.json({ error: "Chunk size does not match Content-Range.", receivedBytes: received }, { status: 400 });
  }

  const newReceived = range.start + written;
  if (newReceived < size) {
    await prisma.upload.update({ where: { id }, data: { receivedBytes: BigInt(newReceived) } });
    return NextResponse.json({ id, status: "RECEIVING", receivedBytes: newReceived });
  }

  const finalPath = await finalizeUpload(id, extensionFor(upload.mimeType, upload.filename));
  await prisma.upload.update({
    where: { id },
    data: { receivedBytes: BigInt(newReceived), status: "COMPLETE", tmpPath: finalPath },
  });
  return NextResponse.json({ id, status: "COMPLETE", receivedBytes: newReceived });
}
