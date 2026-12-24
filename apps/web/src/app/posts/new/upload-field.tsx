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
    <div className={`upload-box${state === "done" ? " upload-box-done" : ""}`}>
      <input
        type="file"
        accept="video/*"
        disabled={state === "uploading"}
        className="file-input"
        onChange={(e) => e.target.files?.[0] && start(e.target.files[0])}
      />

      {state === "idle" && <p className="field-hint">Select a video file (MP4 or MOV) to upload in chunks to the server.</p>}

      {state === "uploading" && (
        <div className="stack-sm">
          <div className="upload-progress-row">
            <progress value={percent} max={100} />
            <span className="upload-percent">{percent}%</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handle.current?.cancel()}>
              Cancel
            </button>
          </div>
          <p className="field-hint">Uploading {fileName}...</p>
        </div>
      )}

      {state === "done" && (
        <p className="alert alert-success">
          <span>
            ✔ <strong>{fileName}</strong> uploaded
          </span>
        </p>
      )}

      {state === "error" && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
    </div>
  );
}
