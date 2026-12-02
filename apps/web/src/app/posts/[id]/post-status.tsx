"use client";

import { useEffect, useState } from "react";
import type { PostView, TargetView } from "@/lib/post-view";
import { PLATFORM_LABEL, StatusBadge } from "../../status-badge";

const running = (p: PostView) => p.targets.some((t) => t.status === "PENDING" || t.status === "UPLOADING");
const uploading = (p: PostView) => p.targets.some((t) => t.status === "UPLOADING");

export function PostStatus({ initial }: { initial: PostView }) {
  const [post, setPost] = useState(initial);
  const [msg, setMsg] = useState("");
  const [deleting, setDeleting] = useState(false);

  // Poll every 3 s while any publication is still pending or uploading.
  useEffect(() => {
    if (!running(post)) return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/posts/${post.id}`).catch(() => null);
      if (res?.ok) setPost(await res.json());
    }, 3000);
    return () => clearInterval(timer);
  }, [post]);

  async function retry(t: TargetView) {
    setMsg("");
    const res = await fetch(`/api/targets/${t.id}/retry`, { method: "POST" });
    if (!res.ok) return setMsg((await res.json().catch(() => ({}))).error ?? "Could not retry.");
    const fresh = await fetch(`/api/posts/${post.id}`);
    if (fresh.ok) setPost(await fresh.json());
  }

  async function removePost() {
    const confirmed = window.confirm(
      "Delete this post from Fanout? This only removes the record from Fanout (it does not delete videos already published on platforms) and deletes the local video file if it still exists.",
    );
    if (!confirmed) return;
    setMsg("");
    setDeleting(true);
    try {
      const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
      if (!res.ok) {
        setMsg((await res.json().catch(() => ({}))).error ?? "Could not delete the post.");
        setDeleting(false);
        return;
      }
      window.location.href = "/";
    } catch {
      setMsg("Could not delete the post.");
      setDeleting(false);
    }
  }

  const isUploading = uploading(post);

  return (
    <div>
      {post.videoDeleted && <p><small>The video file was deleted from the server after publishing.</small></p>}
      <table cellPadding={8} style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr style={{ textAlign: "left" }}>
            <th>Platform</th>
            <th>Status</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {post.targets.map((t) => (
            <tr key={t.id} style={{ borderTop: "1px solid #ddd", verticalAlign: "top" }}>
              <td>{PLATFORM_LABEL[t.platform]}</td>
              <td>
                <StatusBadge target={t} scheduledAt={post.scheduledAt} />
                {t.status === "UPLOADING" && (
                  <div>
                    <progress value={t.progress} max={100} />
                  </div>
                )}
              </td>
              <td>
                {t.url && (
                  <a href={t.url} target="_blank" rel="noreferrer">
                    Open video
                  </a>
                )}
                {t.errorMessage && <div style={{ color: "#b3261e" }}>{t.errorMessage}</div>}
                {t.status === "ERROR" && !post.videoDeleted && (
                  <button type="button" onClick={() => retry(t)}>
                    Retry
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {msg && <p role="alert" style={{ color: "crimson" }}>{msg}</p>}
      <div style={{ marginTop: 24 }}>
        <button
          type="button"
          onClick={removePost}
          disabled={deleting || isUploading}
          title={isUploading ? "Wait until the active upload finishes before deleting." : undefined}
          style={{ color: "#b3261e", border: "1px solid #b3261e", background: "transparent", padding: "6px 12px", cursor: deleting || isUploading ? "not-allowed" : "pointer" }}
        >
          {deleting ? "Deleting..." : "Delete post"}
        </button>
      </div>
    </div>
  );
}
