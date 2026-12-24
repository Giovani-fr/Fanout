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
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

  async function copyCaption(t: TargetView) {
    try {
      await navigator.clipboard.writeText(t.caption ?? "");
      setCopiedId(t.id);
      setTimeout(() => setCopiedId((curr) => (curr === t.id ? null : curr)), 2000);
    } catch {
      setMsg("Could not copy the caption to clipboard.");
    }
  }

  const isUploading = uploading(post);

  return (
    <div className="stack-lg">
      <div className="post-detail-head">
        <div>
          <h1>{post.title}</h1>
          <div className="post-detail-meta">
            <span>Created {new Date(post.createdAt).toLocaleString()}</span>
            {post.videoDeleted && (
              <span className="badge badge-neutral">Video file cleaned up from server</span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={removePost}
          disabled={deleting || isUploading}
          title={isUploading ? "Wait until the active upload finishes before deleting." : undefined}
          className="btn btn-danger-outline btn-sm"
        >
          {deleting ? "Deleting..." : "Delete post"}
        </button>
      </div>

      <section className="card stack-md">
        <h2>Delivery status</h2>
        <div className="table-wrap">
          <table className="status-table">
            <thead>
              <tr>
                <th>Platform</th>
                <th>Status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {post.targets.map((t) => (
                <tr key={t.id}>
                  <td className="platform-cell">{PLATFORM_LABEL[t.platform]}</td>
                  <td>
                    <StatusBadge target={t} scheduledAt={post.scheduledAt} showPlatform={false} />
                    {t.status === "UPLOADING" && (
                      <div className="status-progress">
                        <progress value={t.progress} max={100} />
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="details-cell">
                      {t.url && !(t.platform === "TIKTOK" && t.mode === "inbox") && (
                        <a href={t.url} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                          Open video
                        </a>
                      )}
                      {t.platform === "TIKTOK" && t.mode === "inbox" && t.status === "PUBLISHED" && (
                        <div className="inbox-notice">
                          <span>Sent to TikTok inbox (draft). Open the TikTok app to finish publishing.</span>
                          <button type="button" onClick={() => copyCaption(t)} className="btn btn-secondary btn-sm">
                            {copiedId === t.id ? "Copied!" : "Copy TikTok caption"}
                          </button>
                        </div>
                      )}
                      {t.errorMessage && <div className="error-text">{t.errorMessage}</div>}
                      {t.status === "ERROR" && !post.videoDeleted && (
                        <button type="button" onClick={() => retry(t)} className="btn btn-secondary btn-sm">
                          Retry
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {msg && (
          <p role="alert" className="alert alert-error">
            {msg}
          </p>
        )}
      </section>
    </div>
  );
}
