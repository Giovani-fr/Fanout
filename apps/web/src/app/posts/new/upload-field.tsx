"use client";

import { useRef, useState } from "react";
import { uploadVideo, type UploadHandle } from "@/lib/chunk-upload";

export function UploadField({ onDone }: { onDone: (uploadId: string, fileName: string) => void }) {
  const [percent, setPercent] = useState(0);
  const [state, setState] = useState<"idle" | "uploading" | "done" | "error">("idle");
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const handle = useRef<UploadHandle | null>(null);

  async function start(file: File) {
    setFileName(file.name);
    setState("uploading");
    setError("");
    setPercent(0);
    handle.current = uploadVideo(file, setPercent);
    try {
      const id = await handle.current.promise;
      setState("done");
      onDone(id, file.name);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === "aborted") {
        setState("idle");
      } else {
        setError(msg);
        setState("error");
      }
    }
  }

  return (
    <div>
      <input
        type="file"
        accept="video/*"
        disabled={state === "uploading"}
        onChange={(e) => e.target.files?.[0] && start(e.target.files[0])}
      />
      {state === "uploading" && (
        <div style={{ marginTop: 8 }}>
          <progress value={percent} max={100} style={{ width: 280 }} /> {percent}%{" "}
          <button type="button" onClick={() => handle.current?.cancel()}>
            Cancel
          </button>
        </div>
      )}
      {state === "done" && <p style={{ color: "green" }}>✔ {fileName} uploaded</p>}
      {state === "error" && (
        <p role="alert" style={{ color: "crimson" }}>
          {error}
        </p>
      )}
    </div>
  );
}
