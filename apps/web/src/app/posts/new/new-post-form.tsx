"use client";

import { useState } from "react";
import { LIMITS, parseHashtags, formatHashtags, type Privacy, type Versions } from "@fanout/core/adapt";
import { UploadField } from "./upload-field";

type Tab = "YOUTUBE" | "INSTAGRAM" | "TIKTOK";
type Account = { id: string; displayName: string; problem?: string };
type Accounts = { YOUTUBE: Account[]; INSTAGRAM: Account[] };

const box = { display: "block", width: "100%", padding: 8, boxSizing: "border-box" as const };
const label = { display: "block", marginTop: 12 };

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <small style={{ color: value.length > max ? "crimson" : "gray" }}>
      {value.length}/{max}
    </small>
  );
}

export function NewPostForm({
  aiAvailable,
  accounts,
  defaultPrivacy,
  defaultCleanup,
}: {
  aiAvailable: boolean;
  accounts: Accounts;
  defaultPrivacy: Privacy;
  defaultCleanup: { policy: "NOW" | "AFTER_DAYS" | "NEVER"; days: number };
}) {
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [hashtags, setHashtags] = useState("");
  const [versions, setVersions] = useState<Versions | null>(null);
  const [mode, setMode] = useState("");
  const [useAi, setUseAi] = useState(aiAvailable);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("YOUTUBE");
  const [accountId, setAccountId] = useState(accounts.YOUTUBE[0]?.id ?? "");
  const [igAccountId, setIgAccountId] = useState(accounts.INSTAGRAM[0]?.id ?? "");
  // A platform is published only when it is ticked and has a connected account.
  const [toYoutube, setToYoutube] = useState(accounts.YOUTUBE.length > 0);
  const [toInstagram, setToInstagram] = useState(accounts.INSTAGRAM.length > 0);
  const [savedWarnings, setSavedWarnings] = useState<string[]>([]);
  const [ytTags, setYtTags] = useState("");
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [scheduledAt, setScheduledAt] = useState("");
  const [cleanup, setCleanup] = useState(defaultCleanup.policy);
  const [cleanupDays, setCleanupDays] = useState(defaultCleanup.days);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState<string | null>(null);

  async function generate() {
    setError("");
    setBusy(true);
    const res = await fetch("/api/adapt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, description, hashtags, useAi }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(json.error ?? "Could not generate versions.");
    setVersions(json.versions);
    setYtTags((json.versions as Versions).YOUTUBE.tags.join(", "));
    setMode(json.mode);
    setNotice(json.notice ?? "");
  }

  function patch<K extends Tab>(key: K, changes: Partial<Versions[K]>) {
    setVersions((v) => (v ? { ...v, [key]: { ...v[key], ...changes } } : v));
  }

  async function publish() {
    if (!versions || !uploadId) return;
    setError("");
    setBusy(true);
    const yt = versions.YOUTUBE;
    const targets: Record<string, unknown> = {};
    if (toYoutube) {
      targets.YOUTUBE = { accountId, fields: { ...yt, tags: ytTags.split(",").map((t) => t.trim()).filter(Boolean) } };
    }
    if (toInstagram) targets.INSTAGRAM = { accountId: igAccountId, fields: { caption: versions.INSTAGRAM.caption } };
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        uploadId,
        title,
        description,
        hashtags: parseHashtags(hashtags),
        scheduledAt: when === "schedule" && scheduledAt ? new Date(scheduledAt).toISOString() : null,
        cleanupPolicy: cleanup,
        cleanupAfterDays: cleanupDays,
        targets,
      }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(json.error ?? "Could not save the post.");
    setSavedWarnings(Array.isArray(json.warnings) ? json.warnings : []);
    setSavedId(json.id);
  }

  if (savedId) {
    return (
      <div>
        <p>
          ✔ Post saved. <a href={`/posts/${savedId}`}>View status</a>
        </p>
        {savedWarnings.map((w) => (
          <p key={w} style={{ color: "darkorange" }}>
            <small>{w}</small>
          </p>
        ))}
      </div>
    );
  }

  const youtubeReady = toYoutube && !!accountId;
  const instagramReady = toInstagram && !!igAccountId && versions !== null && versions.INSTAGRAM.caption.length <= LIMITS.instagram.caption;
  const selectionOk = (!toYoutube || youtubeReady) && (!toInstagram || instagramReady) && (toYoutube || toInstagram);
  const canPublish = !!uploadId && !!versions && selectionOk && !busy && (when === "now" || !!scheduledAt);

  return (
    <div>
      <h2>1. Video</h2>
      <UploadField onDone={(id) => setUploadId(id)} />

      <h2>2. Base text</h2>
      <label style={label}>
        Title
        <input style={box} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Recipe tutorial" />
      </label>
      <label style={label}>
        Description
        <textarea style={box} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label style={label}>
        Hashtags
        <input style={box} value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#recipe #cooking" />
      </label>
      <p>
        <button type="button" onClick={generate} disabled={busy || !title.trim()}>
          Generate versions
        </button>{" "}
        {aiAvailable && (
          <label>
            <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Rewrite with AI
          </label>
        )}{" "}
        {mode && <small>mode: {mode === "ai" ? "AI (Claude)" : "templates"}</small>}
        {notice && <small style={{ color: "darkorange" }}> {notice}</small>}
      </p>

      {versions && (
        <>
          <h2>3. Review by platform</h2>
          <div role="tablist" style={{ display: "flex", gap: 8 }}>
            {(["YOUTUBE", "INSTAGRAM", "TIKTOK"] as Tab[]).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} style={{ fontWeight: tab === t ? "bold" : "normal" }}>
                {t === "YOUTUBE" ? "YouTube" : t === "INSTAGRAM" ? "Instagram" : "TikTok"}
              </button>
            ))}
          </div>

          {tab === "YOUTUBE" && (
            <div>
              <label style={label}>
                <input type="checkbox" checked={toYoutube} disabled={accounts.YOUTUBE.length === 0} onChange={(e) => setToYoutube(e.target.checked)} /> Publish to YouTube
              </label>
              <label style={label}>
                Channel{" "}
                {accounts.YOUTUBE.length === 0 ? (
                  <a href="/accounts">Connect a YouTube account first</a>
                ) : (
                  <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                    {accounts.YOUTUBE.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              <label style={label}>
                Title <Counter value={versions.YOUTUBE.title} max={LIMITS.youtube.title} />
                <input style={box} value={versions.YOUTUBE.title} onChange={(e) => patch("YOUTUBE", { title: e.target.value })} />
              </label>
              <label style={label}>
                Description
                <textarea
                  style={box}
                  rows={6}
                  value={versions.YOUTUBE.description}
                  onChange={(e) => patch("YOUTUBE", { description: e.target.value })}
                />
              </label>
              <label style={label}>
                SEO tags (comma separated)
                <input style={box} value={ytTags} onChange={(e) => setYtTags(e.target.value)} />
              </label>
              <label style={label}>
                Hashtags
                <input
                  style={box}
                  value={formatHashtags(versions.YOUTUBE.hashtags)}
                  onChange={(e) => patch("YOUTUBE", { hashtags: parseHashtags(e.target.value) })}
                />
              </label>
              <label style={label}>
                Visibility{" "}
                <select value={versions.YOUTUBE.privacy} onChange={(e) => patch("YOUTUBE", { privacy: e.target.value as Privacy })}>
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </label>
            </div>
          )}

          {tab === "INSTAGRAM" && (
            <div>
              <label style={label}>
                <input type="checkbox" checked={toInstagram} disabled={accounts.INSTAGRAM.length === 0} onChange={(e) => setToInstagram(e.target.checked)} /> Publish to Instagram as a Reel
              </label>
              <label style={label}>
                Account{" "}
                {accounts.INSTAGRAM.length === 0 ? (
                  <a href="/accounts">Connect an Instagram account first</a>
                ) : (
                  <select value={igAccountId} onChange={(e) => setIgAccountId(e.target.value)}>
                    {accounts.INSTAGRAM.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                        {a.problem ? " (login needs reconnecting)" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              {accounts.INSTAGRAM.find((a) => a.id === igAccountId)?.problem && (
                <p role="alert" style={{ color: "crimson" }}>
                  <small>{accounts.INSTAGRAM.find((a) => a.id === igAccountId)?.problem} Reconnect it on the Accounts page.</small>
                </p>
              )}
              <p>
                <small>
                  Reels: MP4 or MOV up to 300 MB, 3 seconds to 15 minutes, 9:16 recommended, index (moov) at the start of the file. The
                  hashtags go inside the caption.
                </small>
              </p>
              <label style={label}>
                Caption <Counter value={versions.INSTAGRAM.caption} max={LIMITS.instagram.caption} />
                <textarea style={box} rows={6} value={versions.INSTAGRAM.caption} onChange={(e) => patch("INSTAGRAM", { caption: e.target.value })} />
              </label>
            </div>
          )}

          {tab === "TIKTOK" && (
            <div>
              <p>
                <small>Publishing to this platform is not available yet. You can still preview the adapted text.</small>
              </p>
              <label style={label}>
                Caption <Counter value={versions.TIKTOK.caption} max={LIMITS.tiktok.caption} />
                <textarea style={box} rows={5} value={versions.TIKTOK.caption} onChange={(e) => patch("TIKTOK", { caption: e.target.value })} />
              </label>
              <label style={label}>
                Hashtags
                <input
                  style={box}
                  value={formatHashtags(versions.TIKTOK.hashtags)}
                  onChange={(e) => patch("TIKTOK", { hashtags: parseHashtags(e.target.value) })}
                />
              </label>
            </div>
          )}

          <h2>4. When and cleanup</h2>
          <label>
            <input type="radio" checked={when === "now"} onChange={() => setWhen("now")} /> Publish now
          </label>{" "}
          <label>
            <input type="radio" checked={when === "schedule"} onChange={() => setWhen("schedule")} /> Schedule{" "}
            <input type="datetime-local" disabled={when !== "schedule"} value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
          </label>
          <label style={label}>
            Delete the video file after publishing{" "}
            <select value={cleanup} onChange={(e) => setCleanup(e.target.value as typeof cleanup)}>
              <option value="NOW">right away</option>
              <option value="AFTER_DAYS">after N days</option>
              <option value="NEVER">never</option>
            </select>{" "}
            {cleanup === "AFTER_DAYS" && (
              <input type="number" min={1} max={365} value={cleanupDays} onChange={(e) => setCleanupDays(Number(e.target.value))} style={{ width: 70 }} />
            )}
          </label>

          <p style={{ marginTop: 20 }}>
            <button type="button" onClick={publish} disabled={!canPublish}>
              {when === "now" ? "Publish" : "Schedule"}
            </button>
          </p>
        </>
      )}

      {error && (
        <p role="alert" style={{ color: "crimson" }}>
          {error}
        </p>
      )}
    </div>
  );
}
