import { createWriteStream } from "node:fs";
import { mkdir, open, rename, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const CHUNK_MAX_BYTES = 16 * 1024 * 1024;

export function uploadDir(): string {
  return process.env.UPLOAD_DIR ?? "/data/uploads";
}

export function maxUploadBytes(): number {
  return Number(process.env.MAX_UPLOAD_MB ?? 2048) * 1024 * 1024;
}

const EXT_BY_MIME: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv",
  "video/mpeg": ".mpg",
  "video/x-msvideo": ".avi",
};

export function extensionFor(mime: string, filename: string): string {
  const fromName = path.extname(filename).toLowerCase();
  if (/^\.[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  return EXT_BY_MIME[mime] ?? ".bin";
}

/** Paths are derived only from the generated id, never from the client filename. */
export function partPath(id: string) {
  return path.join(uploadDir(), "tmp", `${id}.part`);
}
export function finalPath(id: string, ext: string) {
  return path.join(uploadDir(), "videos", `${id}${ext}`);
}

export async function createPartFile(id: string): Promise<string> {
  const p = partPath(id);
  await mkdir(path.dirname(p), { recursive: true });
  const fh = await open(p, "a");
  await fh.close();
  return p;
}

/**
 * Streams a request body to `file` starting at byte `start`.
 * Nothing is buffered in memory. Returns the number of bytes written.
 * Throws if the stream exceeds `maxBytes`.
 */
export async function writeChunk(
  file: string,
  start: number,
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<number> {
  if (!body) return 0;
  let written = 0;
  const source = Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>);
  source.on("data", (chunk: Buffer) => {
    written += chunk.length;
    if (written > maxBytes) source.destroy(new Error("Chunk too large"));
  });
  // flags "r+" keeps existing content and lets us write at an offset (resume).
  await pipeline(source, createWriteStream(file, { flags: "r+", start }));
  return written;
}

export async function fileSize(file: string): Promise<number> {
  return (await stat(file)).size;
}

export async function finalizeUpload(id: string, ext: string): Promise<string> {
  const dest = finalPath(id, ext);
  await mkdir(path.dirname(dest), { recursive: true });
  await rename(partPath(id), dest);
  return dest;
}

/** Parses "bytes 0-1023/4096". */
export function parseContentRange(header: string | null): { start: number; end: number; total: number } | null {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header ?? "");
  if (!m) return null;
  const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (end < start || end >= total) return null;
  return { start, end, total };
}
