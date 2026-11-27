// Browser-side resumable uploader. Uses XHR (fetch has no upload progress) and Blob.slice,
// so the whole file is never loaded into memory.
// Chunk stays below the 10 MB request-body buffer Next.js applies to routes matched by middleware.
const CHUNK_SIZE = 5 * 1024 * 1024;
const MAX_RETRIES = 5;

export interface UploadHandle {
  promise: Promise<string>;
  cancel: () => void;
}

function sendChunk(
  url: string,
  blob: Blob,
  range: string,
  onProgress: (loaded: number) => void,
  register: (xhr: XMLHttpRequest) => void,
): Promise<{ status: number; json: { receivedBytes?: number; error?: string } }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Range", range);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let json = {};
      try {
        json = JSON.parse(xhr.responseText);
      } catch {}
      resolve({ status: xhr.status, json });
    };
    xhr.onerror = () => reject(new Error("network"));
    xhr.onabort = () => reject(new Error("aborted"));
    xhr.send(blob);
  });
}

export function uploadVideo(file: File, onProgress: (percent: number) => void): UploadHandle {
  let current: XMLHttpRequest | null = null;
  let cancelled = false;

  const promise = (async () => {
    const init = await fetch("/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ filename: file.name, mimeType: file.type, size: file.size }),
    });
    const created = await init.json().catch(() => ({}));
    if (!init.ok) throw new Error(created.error ?? "Could not start the upload.");
    const url = `/api/uploads/${created.id}`;

    let offset = 0;
    let retries = 0;
    while (offset < file.size) {
      if (cancelled) throw new Error("aborted");
      const end = Math.min(offset + CHUNK_SIZE, file.size) - 1;
      try {
        const base = offset;
        const { status, json } = await sendChunk(
          url,
          file.slice(offset, end + 1),
          `bytes ${offset}-${end}/${file.size}`,
          (loaded) => onProgress(Math.min(99, Math.floor(((base + loaded) / file.size) * 100))),
          (x) => (current = x),
        );
        if (status === 409 && typeof json.receivedBytes === "number") {
          offset = json.receivedBytes; // server tells us where to resume
          continue;
        }
        if (status >= 400 && status < 500) throw new Error(json.error ?? `Upload failed (${status}).`);
        if (status >= 500) throw new Error("retry");
        offset = end + 1;
        retries = 0;
      } catch (e) {
        if (cancelled || (e as Error).message === "aborted") throw new Error("aborted");
        const retryable = (e as Error).message === "network" || (e as Error).message === "retry";
        if (!retryable || ++retries > MAX_RETRIES) {
          throw e instanceof Error && !retryable ? e : new Error("Connection lost during upload.");
        }
        // Ask the server where we are, then retry with backoff.
        await new Promise((r) => setTimeout(r, 1000 * 2 ** retries));
        const state = await fetch(url).then((r) => r.json()).catch(() => null);
        if (state && typeof state.receivedBytes === "number") offset = state.receivedBytes;
      }
    }
    onProgress(100);
    return created.id as string;
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      current?.abort();
    },
  };
}
