"use client";

import { useState } from "react";
import { UploadField } from "./upload-field";

export default function NewPostPage() {
  const [uploadId, setUploadId] = useState<string | null>(null);

  return (
    <main style={{ padding: 32, maxWidth: 720 }}>
      <p>
        <a href="/">← Home</a>
      </p>
      <h1>New post</h1>
      <h2>1. Video</h2>
      <UploadField onDone={(id) => setUploadId(id)} />
      {uploadId && <p>Upload id: {uploadId}</p>}
    </main>
  );
}
