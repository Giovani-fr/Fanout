"use client";

import { useEffect, useState } from "react";
import { LIMITS, parseHashtags, formatHashtags, type Privacy, type Versions } from "@fanout/core/adapt";
import { validateTikTokFields } from "@/lib/tiktok-fields";
import { UploadField } from "./upload-field";

type Tab = "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS" | "FACEBOOK";
type Account = { id: string; displayName: string; problem?: string };
type Accounts = { YOUTUBE: Account[]; INSTAGRAM: Account[]; TIKTOK: Account[]; THREADS: Account[]; FACEBOOK: Account[] };

interface CreatorInfo {
  creatorAvatarUrl: string | null;
  creatorUsername: string | null;
  creatorNickname: string | null;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
}

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Public to everyone",
  MUTUAL_FOLLOW_FRIENDS: "Friends (mutual followers)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me (private)",
};

const MUSIC_USAGE_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
const BRANDED_CONTENT_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";

const box = { display: "block", width: "100%", padding: 8, boxSizing: "border-box" as const };
const label = { display: "block", marginTop: 12 };

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <small style={{ color: value.length > max ? "crimson" : "gray" }}>
      {value.length}/{max}
    </small>
  );
}

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

function ByteCounter({ value, max }: { value: string; max: number }) {
  const bytes = utf8Bytes(value);
  return (
    <small style={{ color: bytes > max || value.length > max ? "crimson" : "gray" }}>
      {bytes}/{max}
    </small>
  );
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${sec}s (${mins} min ${rem}s)` : `${sec}s (${mins} min)`;
}

export function NewPostForm({
  aiAvailable,
  accounts,
  defaultPrivacy,
  defaultCleanup,
  defaultTikTokMode = "direct",
}: {
  aiAvailable: boolean;
  accounts: Accounts;
  defaultPrivacy: Privacy;
  defaultCleanup: { policy: "NOW" | "AFTER_DAYS" | "NEVER"; days: number };
  defaultTikTokMode?: "direct" | "inbox";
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
  const [ttAccountId, setTtAccountId] = useState(accounts.TIKTOK[0]?.id ?? "");
  const [thAccountId, setThAccountId] = useState(accounts.THREADS[0]?.id ?? "");
  const [fbAccountId, setFbAccountId] = useState(accounts.FACEBOOK[0]?.id ?? "");
  // A platform is published only when it is ticked and has a connected account.
  const [toYoutube, setToYoutube] = useState(accounts.YOUTUBE.length > 0);
  const [toInstagram, setToInstagram] = useState(accounts.INSTAGRAM.length > 0);
  const [toThreads, setToThreads] = useState(accounts.THREADS.length > 0);
  const [toFacebook, setToFacebook] = useState(accounts.FACEBOOK.length > 0);
  const [fbFormat, setFbFormat] = useState<"reel" | "video">("reel");
  const [fbTitle, setFbTitle] = useState("");
  // TikTok Direct Post requires explicit privacy & consent choices, so start ticked only if TikTok is the sole connected platform.
  const [toTiktok, setToTiktok] = useState(
    accounts.YOUTUBE.length === 0 &&
      accounts.INSTAGRAM.length === 0 &&
      accounts.THREADS.length === 0 &&
      accounts.FACEBOOK.length === 0 &&
      accounts.TIKTOK.length > 0,
  );

  // TikTok state (all defaults follow the 6 mandatory Direct Post UX guidelines).
  const [ttMode, setTtMode] = useState<"direct" | "inbox">(defaultTikTokMode);
  const [ttLoading, setTtLoading] = useState(false);
  const [ttInfo, setTtInfo] = useState<CreatorInfo | null>(null);
  const [ttInfoError, setTtInfoError] = useState("");
  const [ttReauthRequired, setTtReauthRequired] = useState(false);
  const [ttPrivacy, setTtPrivacy] = useState(""); // MUST start empty (no pre-selected privacy level)
  const [ttAllowComment, setTtAllowComment] = useState(false);
  const [ttAllowDuet, setTtAllowDuet] = useState(false);
  const [ttAllowStitch, setTtAllowStitch] = useState(false);
  const [ttCommercial, setTtCommercial] = useState(false);
  const [ttBrandOrganic, setTtBrandOrganic] = useState(false);
  const [ttBrandContent, setTtBrandContent] = useState(false);
  const [ttConsent, setTtConsent] = useState(false);

  const [savedWarnings, setSavedWarnings] = useState<string[]>([]);
  const [ytTags, setYtTags] = useState("");
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [scheduledAt, setScheduledAt] = useState("");
  const [cleanup, setCleanup] = useState(defaultCleanup.policy);
  const [cleanupDays, setCleanupDays] = useState(defaultCleanup.days);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState<string | null>(null);

  // Fetch TikTok creator_info whenever TikTok is enabled or the selected TikTok account changes.
  useEffect(() => {
    if (!toTiktok || !ttAccountId) return;
    let cancelled = false;
    setTtLoading(true);
    setTtInfo(null);
    setTtInfoError("");
    setTtReauthRequired(false);
    setTtPrivacy("");
    setTtAllowComment(false);
    setTtAllowDuet(false);
    setTtAllowStitch(false);

    fetch(`/api/tiktok/creator-info?accountId=${encodeURIComponent(ttAccountId)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setTtInfoError(json.error ?? "Could not load TikTok creator info.");
          setTtReauthRequired(Boolean(json.reauthRequired));
          setTtLoading(false);
          return;
        }
        setTtInfo(json as CreatorInfo);
        setTtLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setTtInfoError("Could not reach the server to load TikTok creator info.");
        setTtLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [toTiktok, ttAccountId]);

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
    setFbTitle(title.trim().slice(0, 255));
    setMode(json.mode);
    setNotice(json.notice ?? "");
  }

  function patch<K extends Tab>(key: K, changes: Partial<Versions[K]>) {
    setVersions((v) => (v ? { ...v, [key]: { ...v[key], ...changes } } : v));
  }

  function buildTikTokFields() {
    const caption = versions?.TIKTOK.caption ?? "";
    if (ttMode === "inbox") {
      return { mode: "inbox" as const, caption };
    }
    return {
      mode: "direct" as const,
      caption,
      privacyLevel: ttPrivacy,
      disableComment: !(ttAllowComment && !ttInfo?.commentDisabled),
      disableDuet: !(ttAllowDuet && !ttInfo?.duetDisabled),
      disableStitch: !(ttAllowStitch && !ttInfo?.stitchDisabled),
      commercialDisclosure: ttCommercial,
      brandOrganicToggle: ttCommercial && ttBrandOrganic,
      brandContentToggle: ttCommercial && ttBrandContent,
      consentAccepted: ttConsent,
      creatorUsername: ttInfo?.creatorUsername ?? undefined,
    };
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
    if (toTiktok) targets.TIKTOK = { accountId: ttAccountId, fields: buildTikTokFields() };
    if (toThreads) targets.THREADS = { accountId: thAccountId, fields: { caption: versions.THREADS.caption } };
    if (toFacebook) {
      targets.FACEBOOK = {
        accountId: fbAccountId,
        fields: {
          format: fbFormat,
          caption: versions.FACEBOOK.caption,
          ...(fbTitle.trim() ? { title: fbTitle.trim() } : {}),
        },
      };
    }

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

  const tiktokValidation = toTiktok && versions ? validateTikTokFields(buildTikTokFields()) : null;
  const tiktokDirectLoaded = ttMode !== "direct" || (!!ttInfo && !ttLoading && !ttInfoError);
  const tiktokValidationError =
    toTiktok && versions
      ? !ttAccountId
        ? "Select a TikTok account."
        : versions.TIKTOK.caption.length > LIMITS.tiktok.caption
          ? `TikTok caption: ${LIMITS.tiktok.caption} characters at most.`
          : !tiktokDirectLoaded
            ? ttLoading
              ? "Waiting for TikTok creator info to load..."
              : ttInfoError || "TikTok creator info could not be loaded."
            : tiktokValidation && !tiktokValidation.ok
              ? tiktokValidation.error
              : ""
      : "";

  const youtubeReady = toYoutube && !!accountId;
  const instagramReady = toInstagram && !!igAccountId && versions !== null && versions.INSTAGRAM.caption.length <= LIMITS.instagram.caption;
  const tiktokReady = toTiktok && !!ttAccountId && versions !== null && !tiktokValidationError;
  const threadsReady =
    toThreads &&
    !!thAccountId &&
    versions !== null &&
    versions.THREADS.caption.length <= LIMITS.threads.caption &&
    utf8Bytes(versions.THREADS.caption) <= LIMITS.threads.caption;
  const facebookReady =
    toFacebook && !!fbAccountId && versions !== null && versions.FACEBOOK.caption.length <= LIMITS.facebook.caption && fbTitle.length <= 255;
  const selectionOk =
    (!toYoutube || youtubeReady) &&
    (!toInstagram || instagramReady) &&
    (!toTiktok || tiktokReady) &&
    (!toThreads || threadsReady) &&
    (!toFacebook || facebookReady) &&
    (toYoutube || toInstagram || toTiktok || toThreads || toFacebook);
  const canPublish = !!uploadId && !!versions && selectionOk && !busy && (when === "now" || !!scheduledAt);

  const selectedTikTokAccount = accounts.TIKTOK.find((a) => a.id === ttAccountId);
  const brandedContentActive = ttCommercial && ttBrandContent;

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
            {(["YOUTUBE", "INSTAGRAM", "TIKTOK", "THREADS", "FACEBOOK"] as Tab[]).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} style={{ fontWeight: tab === t ? "bold" : "normal" }}>
                {t === "YOUTUBE" ? "YouTube" : t === "INSTAGRAM" ? "Instagram" : t === "TIKTOK" ? "TikTok" : t === "THREADS" ? "Threads" : "Facebook"}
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
              <label style={label}>
                <input
                  type="checkbox"
                  checked={toTiktok}
                  disabled={accounts.TIKTOK.length === 0}
                  onChange={(e) => setToTiktok(e.target.checked)}
                />{" "}
                Publish to TikTok
              </label>
              <label style={label}>
                Account{" "}
                {accounts.TIKTOK.length === 0 ? (
                  <a href="/accounts">Connect a TikTok account first</a>
                ) : (
                  <select value={ttAccountId} onChange={(e) => setTtAccountId(e.target.value)}>
                    {accounts.TIKTOK.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                        {a.problem ? " (login needs reconnecting)" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              {selectedTikTokAccount?.problem && (
                <p role="alert" style={{ color: "crimson" }}>
                  <small>
                    {selectedTikTokAccount.problem} <a href="/accounts">Reconnect on Accounts</a>
                  </small>
                </p>
              )}

              {toTiktok && ttLoading && (
                <p>
                  <small>Loading TikTok creator info...</small>
                </p>
              )}

              {toTiktok && ttInfoError && (
                <p role="alert" style={{ color: "crimson" }}>
                  <small>
                    {ttInfoError}{" "}
                    {ttReauthRequired && <a href="/accounts">Reconnect TikTok</a>}
                  </small>
                </p>
              )}

              {toTiktok && ttInfo && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, padding: 8, border: "1px solid #ddd" }}>
                  {ttInfo.creatorAvatarUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={ttInfo.creatorAvatarUrl} alt="" width={36} height={36} style={{ borderRadius: "50%" }} />
                  )}
                  <div>
                    <div>
                      <strong>{ttInfo.creatorNickname || ttInfo.creatorUsername || selectedTikTokAccount?.displayName}</strong>
                      {ttInfo.creatorUsername && <span> (@{ttInfo.creatorUsername})</span>}
                    </div>
                    {ttInfo.maxVideoPostDurationSec !== null && (
                      <small>Max video duration: {formatDuration(ttInfo.maxVideoPostDurationSec)}</small>
                    )}
                  </div>
                </div>
              )}

              <div style={{ marginTop: 12 }}>
                <label>
                  <input type="radio" checked={ttMode === "direct"} onChange={() => setTtMode("direct")} /> Direct Post
                </label>{" "}
                <label>
                  <input type="radio" checked={ttMode === "inbox"} onChange={() => setTtMode("inbox")} /> Inbox (Draft)
                </label>
              </div>

              <label style={label}>
                Caption <Counter value={versions.TIKTOK.caption} max={LIMITS.tiktok.caption} />
                <textarea style={box} rows={5} value={versions.TIKTOK.caption} onChange={(e) => patch("TIKTOK", { caption: e.target.value })} />
              </label>

              {ttMode === "inbox" ? (
                <p>
                  <small>
                    Inbox mode sends the video to your TikTok app drafts without caption or privacy settings. You can copy the caption above
                    from the post status page once uploaded.
                  </small>
                </p>
              ) : (
                toTiktok && (
                  <div style={{ marginTop: 12 }}>
                    <label style={label}>
                      Privacy{" "}
                      <select value={ttPrivacy} onChange={(e) => setTtPrivacy(e.target.value)} disabled={!ttInfo}>
                        <option value="">-- Select privacy --</option>
                        {(ttInfo?.privacyLevelOptions ?? []).map((opt) => (
                          <option key={opt} value={opt} disabled={brandedContentActive && opt === "SELF_ONLY"}>
                            {PRIVACY_LABELS[opt] ?? opt}
                          </option>
                        ))}
                      </select>
                    </label>

                    <fieldset style={{ marginTop: 12, padding: 10, border: "1px solid #ddd" }}>
                      <legend>Interactions</legend>
                      <label style={{ display: "block" }}>
                        <input
                          type="checkbox"
                          checked={ttAllowComment && !ttInfo?.commentDisabled}
                          disabled={!ttInfo || ttInfo.commentDisabled}
                          onChange={(e) => setTtAllowComment(e.target.checked)}
                        />{" "}
                        Allow Comment {ttInfo?.commentDisabled && <small>(disabled in creator settings)</small>}
                      </label>
                      <label style={{ display: "block" }}>
                        <input
                          type="checkbox"
                          checked={ttAllowDuet && !ttInfo?.duetDisabled}
                          disabled={!ttInfo || ttInfo.duetDisabled}
                          onChange={(e) => setTtAllowDuet(e.target.checked)}
                        />{" "}
                        Allow Duet {ttInfo?.duetDisabled && <small>(disabled in creator settings)</small>}
                      </label>
                      <label style={{ display: "block" }}>
                        <input
                          type="checkbox"
                          checked={ttAllowStitch && !ttInfo?.stitchDisabled}
                          disabled={!ttInfo || ttInfo.stitchDisabled}
                          onChange={(e) => setTtAllowStitch(e.target.checked)}
                        />{" "}
                        Allow Stitch {ttInfo?.stitchDisabled && <small>(disabled in creator settings)</small>}
                      </label>
                    </fieldset>

                    <fieldset style={{ marginTop: 12, padding: 10, border: "1px solid #ddd" }}>
                      <legend>Commercial content</legend>
                      <label style={{ display: "block" }}>
                        <input
                          type="checkbox"
                          checked={ttCommercial}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setTtCommercial(next);
                            if (!next) {
                              setTtBrandOrganic(false);
                              setTtBrandContent(false);
                            }
                          }}
                        />{" "}
                        Commercial content disclosure (promote yourself, a brand or a third party)
                      </label>
                      {ttCommercial && (
                        <div style={{ marginLeft: 20, marginTop: 6 }}>
                          <label style={{ display: "block" }}>
                            <input
                              type="checkbox"
                              checked={ttBrandOrganic}
                              onChange={(e) => setTtBrandOrganic(e.target.checked)}
                            />{" "}
                            Your brand <small>(promotes your own business or product)</small>
                          </label>
                          <label style={{ display: "block" }}>
                            <input
                              type="checkbox"
                              checked={ttBrandContent}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setTtBrandContent(next);
                                if (next && ttPrivacy === "SELF_ONLY") setTtPrivacy("");
                              }}
                            />{" "}
                            Branded content <small>(promotes a third party; cannot be private / Only me)</small>
                          </label>
                        </div>
                      )}
                    </fieldset>

                    <label style={{ display: "block", marginTop: 12 }}>
                      <input type="checkbox" checked={ttConsent} onChange={(e) => setTtConsent(e.target.checked)} />{" "}
                      {brandedContentActive ? (
                        <>
                          By posting, you agree to TikTok&apos;s{" "}
                          <a href={BRANDED_CONTENT_URL} target="_blank" rel="noreferrer">
                            Branded Content Policy
                          </a>{" "}
                          and{" "}
                          <a href={MUSIC_USAGE_URL} target="_blank" rel="noreferrer">
                            Music Usage Confirmation
                          </a>
                          .
                        </>
                      ) : (
                        <>
                          By posting, you agree to TikTok&apos;s{" "}
                          <a href={MUSIC_USAGE_URL} target="_blank" rel="noreferrer">
                            Music Usage Confirmation
                          </a>
                          .
                        </>
                      )}
                    </label>
                  </div>
                )
              )}
            </div>
          )}

          {tab === "THREADS" && (
            <div>
              <label style={label}>
                <input
                  type="checkbox"
                  checked={toThreads}
                  disabled={accounts.THREADS.length === 0}
                  onChange={(e) => setToThreads(e.target.checked)}
                />{" "}
                Publish to Threads
              </label>
              <label style={label}>
                Account{" "}
                {accounts.THREADS.length === 0 ? (
                  <a href="/accounts">Connect a Threads account first</a>
                ) : (
                  <select value={thAccountId} onChange={(e) => setThAccountId(e.target.value)}>
                    {accounts.THREADS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                        {a.problem ? " (login needs reconnecting)" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              {accounts.THREADS.find((a) => a.id === thAccountId)?.problem && (
                <p role="alert" style={{ color: "crimson" }}>
                  <small>{accounts.THREADS.find((a) => a.id === thAccountId)?.problem} Reconnect it on the Accounts page.</small>
                </p>
              )}
              <p>
                <small>
                  Threads video: MP4 or MOV up to 1 GB and 5 minutes. Publishing video on Threads uses <code>MEDIA_PUBLIC_URL</code> (temporary
                  HTTPS link via <code>apps/media</code>). Hashtags go inside the text (up to 500 characters / UTF-8 bytes).
                </small>
              </p>
              <label style={label}>
                Text <ByteCounter value={versions.THREADS.caption} max={LIMITS.threads.caption} />
                <textarea style={box} rows={5} value={versions.THREADS.caption} onChange={(e) => patch("THREADS", { caption: e.target.value })} />
              </label>
            </div>
          )}

          {tab === "FACEBOOK" && (
            <div>
              <label style={label}>
                <input
                  type="checkbox"
                  checked={toFacebook}
                  disabled={accounts.FACEBOOK.length === 0}
                  onChange={(e) => setToFacebook(e.target.checked)}
                />{" "}
                Publish to Facebook Page
              </label>
              <label style={label}>
                Page{" "}
                {accounts.FACEBOOK.length === 0 ? (
                  <a href="/accounts">Connect a Facebook Page first</a>
                ) : (
                  <select value={fbAccountId} onChange={(e) => setFbAccountId(e.target.value)}>
                    {accounts.FACEBOOK.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.displayName}
                        {a.problem ? " (login needs reconnecting)" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              {accounts.FACEBOOK.find((a) => a.id === fbAccountId)?.problem && (
                <p role="alert" style={{ color: "crimson" }}>
                  <small>{accounts.FACEBOOK.find((a) => a.id === fbAccountId)?.problem} Reconnect it on the Accounts page.</small>
                </p>
              )}
              <div style={{ marginTop: 12 }}>
                <label style={{ display: "block" }}>
                  <input type="radio" checked={fbFormat === "reel"} onChange={() => setFbFormat("reel")} /> Reel (up to 90s)
                </label>
                <label style={{ display: "block", marginTop: 4 }}>
                  <input type="radio" checked={fbFormat === "video"} onChange={() => setFbFormat("video")} /> Page Video (over 90s — uses{" "}
                  <code>MEDIA_PUBLIC_URL</code>)
                </label>
              </div>
              <p>
                <small>
                  Reels: 3 to 90 seconds, up to 30 per 24h (hybrid upload via <code>rupload</code> or <code>MEDIA_PUBLIC_URL</code>). Page Videos
                  (&gt; 90s) require <code>MEDIA_PUBLIC_URL</code>.
                </small>
              </p>
              <label style={label}>
                Title (optional) <Counter value={fbTitle} max={255} />
                <input style={box} value={fbTitle} onChange={(e) => setFbTitle(e.target.value)} />
              </label>
              <label style={label}>
                Caption <Counter value={versions.FACEBOOK.caption} max={LIMITS.facebook.caption} />
                <textarea style={box} rows={6} value={versions.FACEBOOK.caption} onChange={(e) => patch("FACEBOOK", { caption: e.target.value })} />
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

          {toTiktok && tiktokValidationError && (
            <p style={{ color: "darkorange" }}>
              <small>TikTok: {tiktokValidationError}</small>
            </p>
          )}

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
