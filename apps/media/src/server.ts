import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { MEDIA_TOKEN_RE, type MediaGrantStore } from "@fanout/core/media";

/**
 * Public side of Fanout: serves a video at /media/<token> plus /robots.txt
 * (required by Facebook's crawler before fetching /media/<token>), and nothing else.
 * Every other path answers 404 and gives no hint about what exists.
 */
const ROUTE = /^\/media\/([A-Za-z0-9_-]{43})(?:\.(?:mp4|mov))?$/;
const ROBOTS_BODY = "User-agent: *\nAllow: /media/\nDisallow: /\n";
const ROBOTS_LEN = Buffer.byteLength(ROBOTS_BODY, "utf8");

export type RangeResult = { start: number; end: number } | "full" | "unsatisfiable";

/** Single byte ranges only (what downloaders use). Anything odd means "send the whole file". */
export function parseRange(header: string | undefined, size: number): RangeResult {
  if (!header) return "full";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "full";
  if (size === 0) return "unsatisfiable";

  if (m[1] === "") {
    // suffix: the last N bytes
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/** True when `file` is inside `root` (after resolving ".." tricks). */
export function isInside(root: string, file: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function notFound(res: ServerResponse) {
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end("Not found");
}

export interface MediaServerOptions {
  store: MediaGrantStore;
  uploadRoot: string;
  /** Receives a line per request. It never contains the token. */
  log?: (line: string) => void;
}

export function createMediaServer({ store, uploadRoot, log = () => undefined }: MediaServerOptions): Server {
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const pathname = (req.url ?? "").split("?")[0];
    const isMediaPath = pathname === "/media" || pathname.startsWith("/media/");
    const method = req.method ?? "?";

    if (pathname === "/robots.txt") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        log(`${method} /robots.txt -> 405`);
        res.writeHead(405, { allow: "GET, HEAD", "cache-control": "no-store" });
        return void res.end();
      }
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=300",
        "content-length": ROBOTS_LEN,
      });
      log(`${method} /robots.txt -> 200`);
      return void res.end(req.method === "HEAD" ? undefined : ROBOTS_BODY);
    }

    const match = ROUTE.exec(pathname);
    if (!match || !MEDIA_TOKEN_RE.test(match[1])) {
      if (isMediaPath) log(`${method} /media/<redacted> -> 404 (invalid)`);
      return notFound(res);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      log(`${method} /media/<redacted> -> 405`);
      res.writeHead(405, { allow: "GET, HEAD", "cache-control": "no-store" });
      return void res.end();
    }

    // Every request counts against the token, HEAD and Range included.
    const grant = await store.consume(match[1]);
    if (!grant || !isInside(uploadRoot, grant.path)) {
      log(`${method} /media/<redacted> -> 404`);
      return notFound(res);
    }

    const info = await stat(grant.path).catch(() => null);
    if (!info?.isFile()) {
      log(`${method} /media/<redacted> -> 404 (missing)`);
      return notFound(res);
    }
    const size = info.size;

    const range = parseRange(req.headers.range, size);
    const base = {
      "content-type": grant.mime.startsWith("video/") ? grant.mime : "application/octet-stream",
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };

    if (range === "unsatisfiable") {
      res.writeHead(416, { ...base, "content-range": `bytes */${size}` });
      log(`${method} /media/<redacted> -> 416 (${size} bytes)`);
      return void res.end();
    }

    const partial = range !== "full";
    const start = partial ? range.start : 0;
    const end = partial ? range.end : size - 1;
    const len = size === 0 ? 0 : end - start + 1;
    res.writeHead(partial ? 206 : 200, {
      ...base,
      "content-length": len,
      ...(partial ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    });
    log(`${method} /media/<redacted> -> ${partial ? 206 : 200} (${len} bytes, ${start}-${end}/${size})`);

    if (req.method === "HEAD" || size === 0) return void res.end();
    const stream = createReadStream(grant.path, { start, end });
    stream.on("error", () => res.destroy());
    res.on("close", () => stream.destroy()); // the downloader hung up
    stream.pipe(res);
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`error ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("Error");
      } else {
        res.destroy();
      }
    });
  });
}
