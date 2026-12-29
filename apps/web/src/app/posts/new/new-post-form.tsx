"use client";

import { useEffect, useState } from "react";
import { LIMITS, parseHashtags, formatHashtags, utf8ByteLength, type Privacy, type Versions } from "@fanout/core/adapt";
import { validateTikTokFields } from "@/lib/tiktok-fields";
import { UploadField } from "./upload-field";

type Tab = "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS" | "FACEBOOK";
const ALL_TABS: readonly Tab[] = ["YOUTUBE", "INSTAGRAM", "TIKTOK", "THREADS", "FACEBOOK"];
const PLATFORM_LABELS: Record<Tab, string> = {
  YOUTUBE: "YouTube",
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  THREADS: "Threads",
  FACEBOOK: "Facebook",
};
const VISIBILITY_STORAGE_KEY = "fanout:visibility";
const VISIBILITY_OPTIONS: readonly { value: Privacy; label: string }[] = [
  { value: "public", label: "Public" },
  { value: "unlisted", label: "Unlisted" },
  { value: "private", label: "Private" },
];

function parseStoredVisibility(raw: string | null): Privacy {
  return raw === "public" || raw === "unlisted" || raw === "private" ? raw : "public";
}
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

function Counter({ value, max }: { value: string; max: number }) {
  const over = value.length > max;
  return (
    <span className={`counter${over ? " counter-over" : ""}`}>
      {value.length}/{max}
    </span>
  );
}

const codePoints = (s: string) => Array.from(s).length;

function ByteCounter({ value, max }: { value: string; max: number }) {
  const chars = codePoints(value);
  const bytes = utf8ByteLength(value);
  const over = bytes > max || chars > max;
  return (
    <span className={`counter${over ? " counter-over" : ""}`} title={`${chars} characters, ${bytes} UTF-8 bytes (max ${max})`}>
      {chars !== bytes ? `${chars} chars · ${bytes}/${max} B` : `${bytes}/${max}`}
    </span>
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
  defaultPrivacy: _defaultPrivacy,
  defaultCleanup,
  defaultTikTokMode = "direct",
}: {
  aiAvailable: boolean;
  accounts: Accounts;
  defaultPrivacy: Privacy;
  defaultCleanup: { policy: "NOW" | "AFTER_DAYS" | "NEVER"; days: number };
  defaultTikTokMode?: "direct" | "inbox";
}) {
  void _defaultPrivacy;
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
  const [visibility, setVisibility] = useState<Privacy>("public");
  const [ytTags, setYtTags] = useState("");
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [scheduledAt, setScheduledAt] = useState("");
  const [cleanup, setCleanup] = useState(defaultCleanup.policy);
  const [cleanupDays, setCleanupDays] = useState(defaultCleanup.days);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VISIBILITY_STORAGE_KEY);
      if (saved) {
        const next = parseStoredVisibility(saved);
        setVisibility(next);
        setVersions((v) => (v ? { ...v, YOUTUBE: { ...v.YOUTUBE, privacy: next } } : v));
      }
    } catch {
      // Safe fallback to "public" when localStorage is unavailable.
    }
  }, []);

  function updateVisibility(next: Privacy) {
    setVisibility(next);
    try {
      window.localStorage.setItem(VISIBILITY_STORAGE_KEY, next);
    } catch {
      // Ignore storage write failures.
    }
    setVersions((v) => (v ? { ...v, YOUTUBE: { ...v.YOUTUBE, privacy: next } } : v));
  }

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
    setTtCommercial(false);
    setTtBrandOrganic(false);
    setTtBrandContent(false);
    setTtConsent(false);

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
    const generated = json.versions as Versions;
    setVersions({
      ...generated,
      YOUTUBE: { ...generated.YOUTUBE, privacy: visibility },
    });
    setYtTags(generated.YOUTUBE.tags.join(", "));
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
      <section className="card stack-md">
        <div className="alert alert-success">
          <span>
            ✔ <strong>Post saved.</strong> Your video is queued for publishing.
          </span>
          <a href={`/posts/${savedId}`} className="btn btn-primary btn-sm">
            View status
          </a>
        </div>
        {savedWarnings.map((w) => (
          <p key={w} className="alert alert-warning">
            {w}
          </p>
        ))}
      </section>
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

  const threadsChars = versions ? codePoints(versions.THREADS.caption) : 0;
  const threadsBytes = versions ? utf8ByteLength(versions.THREADS.caption) : 0;
  const threadsOverLimit = threadsChars > LIMITS.threads.caption || threadsBytes > LIMITS.threads.caption;
  const threadsError =
    toThreads && versions
      ? !thAccountId
        ? "Select a Threads account."
        : threadsOverLimit
          ? `Threads text exceeds 500 characters / UTF-8 bytes (${threadsChars} chars, ${threadsBytes}/500 bytes).`
          : ""
      : "";

  const youtubeReady =
    toYoutube &&
    !!accountId &&
    versions !== null &&
    versions.YOUTUBE.title.trim().length > 0 &&
    versions.YOUTUBE.title.length <= LIMITS.youtube.title &&
    utf8ByteLength(versions.YOUTUBE.description) <= LIMITS.youtube.descriptionBytes &&
    versions.YOUTUBE.hashtags.length <= LIMITS.youtube.hashtags;
  const instagramReady = toInstagram && !!igAccountId && versions !== null && versions.INSTAGRAM.caption.length <= LIMITS.instagram.caption;
  const tiktokReady = toTiktok && !!ttAccountId && versions !== null && !tiktokValidationError;
  const threadsReady = toThreads && !!thAccountId && versions !== null && !threadsOverLimit;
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

  const selectedIgAccount = accounts.INSTAGRAM.find((a) => a.id === igAccountId);
  const selectedTikTokAccount = accounts.TIKTOK.find((a) => a.id === ttAccountId);
  const selectedThreadsAccount = accounts.THREADS.find((a) => a.id === thAccountId);
  const selectedFbAccount = accounts.FACEBOOK.find((a) => a.id === fbAccountId);
  const brandedContentActive = ttCommercial && ttBrandContent;

  const tabEnabled: Record<Tab, boolean> = {
    YOUTUBE: toYoutube,
    INSTAGRAM: toInstagram,
    TIKTOK: toTiktok,
    THREADS: toThreads,
    FACEBOOK: toFacebook,
  };

  const connectedTabs = ALL_TABS.filter((t) => accounts[t].length > 0);
  const allConnectedSelected = connectedTabs.length > 0 && connectedTabs.every((t) => tabEnabled[t]);

  function setPlatformEnabled(platform: Tab, enabled: boolean) {
    if (accounts[platform].length === 0) return;
    if (platform === "YOUTUBE") setToYoutube(enabled);
    else if (platform === "INSTAGRAM") setToInstagram(enabled);
    else if (platform === "TIKTOK") setToTiktok(enabled);
    else if (platform === "THREADS") setToThreads(enabled);
    else if (platform === "FACEBOOK") setToFacebook(enabled);
  }

  const platformWarnings: Record<Tab, string> = {
    YOUTUBE:
      toYoutube && versions
        ? !accountId
          ? "Select a YouTube channel."
          : !versions.YOUTUBE.title.trim()
            ? "YouTube title is required."
            : versions.YOUTUBE.title.length > LIMITS.youtube.title
              ? `YouTube title exceeds ${LIMITS.youtube.title} characters.`
              : utf8ByteLength(versions.YOUTUBE.description) > LIMITS.youtube.descriptionBytes
                ? `YouTube description exceeds ${LIMITS.youtube.descriptionBytes} bytes.`
                : versions.YOUTUBE.hashtags.length > LIMITS.youtube.hashtags
                  ? `YouTube allows up to ${LIMITS.youtube.hashtags} hashtags.`
                  : ""
        : "",
    INSTAGRAM:
      toInstagram && versions
        ? !igAccountId
          ? "Select an Instagram account."
          : selectedIgAccount?.problem
            ? selectedIgAccount.problem
            : versions.INSTAGRAM.caption.length > LIMITS.instagram.caption
              ? `Instagram caption exceeds ${LIMITS.instagram.caption} characters.`
              : ""
        : "",
    TIKTOK: toTiktok && versions ? selectedTikTokAccount?.problem || tiktokValidationError : "",
    THREADS: toThreads && versions ? selectedThreadsAccount?.problem || threadsError : "",
    FACEBOOK:
      toFacebook && versions
        ? !fbAccountId
          ? "Select a Facebook Page."
          : selectedFbAccount?.problem
            ? selectedFbAccount.problem
            : fbTitle.length > 255
              ? "Facebook title exceeds 255 characters."
              : versions.FACEBOOK.caption.length > LIMITS.facebook.caption
                ? `Facebook caption exceeds ${LIMITS.facebook.caption} characters.`
                : ""
        : "",
  };

  return (
    <div className="stack-lg">
      <section className="step-card">
        <div className="step-header">
          <span className="step-number" aria-hidden="true">1</span>
          <h2>Video</h2>
        </div>
        <UploadField onDone={(id) => setUploadId(id)} />
      </section>

      <section className="step-card">
        <div className="step-header">
          <span className="step-number" aria-hidden="true">2</span>
          <h2>Base text</h2>
        </div>

        <label className="field">
          <span className="field-label">Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Recipe tutorial" />
        </label>

        <label className="field">
          <span className="field-label">Description</span>
          <textarea className="textarea" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>

        <label className="field">
          <span className="field-label">Hashtags</span>
          <input className="input" value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#recipe #cooking" />
        </label>

        <div className="inline-actions">
          <button type="button" className="btn btn-primary" onClick={generate} disabled={busy || !title.trim()}>
            Generate versions
          </button>

          {aiAvailable && (
            <label className="check-row">
              <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />
              <span>Rewrite with AI</span>
            </label>
          )}

          {mode && <span className="badge badge-neutral">mode: {mode === "ai" ? "AI (Claude)" : "templates"}</span>}
        </div>

        {notice && <p className="alert alert-warning">{notice}</p>}
      </section>

      {versions && (
        <>
          <section className="step-card">
            <div className="step-header">
              <span className="step-number" aria-hidden="true">3</span>
              <h2>Platforms</h2>
            </div>

            <div className="platform-quick-controls">
              <div className="platform-quick-section">
                <div className="platform-quick-head">
                  <span className="field-label">Publish to</span>
                  {connectedTabs.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const selectAll = !allConnectedSelected;
                        for (const p of connectedTabs) setPlatformEnabled(p, selectAll);
                      }}
                    >
                      {allConnectedSelected ? "None" : "Select all"}
                    </button>
                  )}
                </div>

                {connectedTabs.length === 0 ? (
                  <p className="field-hint">
                    No connected accounts yet. <a href="/accounts">Connect accounts first</a>.
                  </p>
                ) : (
                  <div className="platform-chips" role="group" aria-label="Quick platform selection">
                    {connectedTabs.map((p) => {
                      const enabled = tabEnabled[p];
                      const warn = platformWarnings[p];
                      return (
                        <div
                          key={p}
                          className={`platform-chip${enabled ? " platform-chip-enabled" : ""}${tab === p ? " platform-chip-active" : ""}${warn ? " platform-chip-warning" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => setPlatformEnabled(p, e.target.checked)}
                            aria-label={`Publish to ${PLATFORM_LABELS[p]}`}
                          />
                          <button type="button" className="platform-chip-name" onClick={() => setTab(p)}>
                            <span>{PLATFORM_LABELS[p]}</span>
                            {warn && (
                              <span className="platform-chip-warn" title={warn} aria-label={warn}>
                                !
                              </span>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="visibility-control">
                <div className="visibility-control-row">
                  <span className="field-label" id="unified-visibility-label">
                    Visibility
                  </span>
                  <div className="segmented-control" role="radiogroup" aria-labelledby="unified-visibility-label">
                    {VISIBILITY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={visibility === opt.value}
                        className={`segmented-option${visibility === opt.value ? " segmented-option-active" : ""}`}
                        onClick={() => updateVisibility(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="field-hint">
                  Applies to YouTube. Instagram, Threads, and Facebook publish publicly via API. TikTok visibility is chosen inside the TikTok tab.
                </p>
              </div>
            </div>

            <div role="tablist" className="platform-tabs" aria-label="Platforms">
              {ALL_TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`platform-tab${tab === t ? " platform-tab-active" : ""}`}
                >
                  <span className={`tab-dot${tabEnabled[t] ? " tab-dot-enabled" : ""}`} aria-hidden="true" />
                  {PLATFORM_LABELS[t]}
                </button>
              ))}
            </div>

            {tab === "YOUTUBE" && (
              <div className="platform-panel">
                <div className="platform-panel-head">
                  <label className={`check-row${accounts.YOUTUBE.length === 0 ? " check-row-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={toYoutube}
                      disabled={accounts.YOUTUBE.length === 0}
                      onChange={(e) => setToYoutube(e.target.checked)}
                    />
                    <span>Publish to YouTube</span>
                  </label>

                  <label className="inline-actions">
                    <span className="field-label">Channel</span>
                    {accounts.YOUTUBE.length === 0 ? (
                      <a href="/accounts">Connect a YouTube account first</a>
                    ) : (
                      <select className="select select-inline" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                        {accounts.YOUTUBE.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                </div>

                <label className="field">
                  <span className="field-label">
                    <span>Title</span>
                    <Counter value={versions.YOUTUBE.title} max={LIMITS.youtube.title} />
                  </span>
                  <input
                    className="input"
                    value={versions.YOUTUBE.title}
                    onChange={(e) => patch("YOUTUBE", { title: e.target.value })}
                  />
                </label>

                <label className="field">
                  <span className="field-label">Description</span>
                  <textarea
                    className="textarea"
                    rows={6}
                    value={versions.YOUTUBE.description}
                    onChange={(e) => patch("YOUTUBE", { description: e.target.value })}
                  />
                </label>

                <label className="field">
                  <span className="field-label">SEO tags (comma separated)</span>
                  <input className="input" value={ytTags} onChange={(e) => setYtTags(e.target.value)} />
                </label>

                <label className="field">
                  <span className="field-label">Hashtags</span>
                  <input
                    className="input"
                    value={formatHashtags(versions.YOUTUBE.hashtags)}
                    onChange={(e) => patch("YOUTUBE", { hashtags: parseHashtags(e.target.value) })}
                  />
                </label>

                <label className="field">
                  <span className="field-label">Visibility</span>
                  <select
                    className="select select-inline"
                    value={versions.YOUTUBE.privacy}
                    onChange={(e) => updateVisibility(e.target.value as Privacy)}
                  >
                    <option value="public">Public</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="private">Private</option>
                  </select>
                </label>
              </div>
            )}

            {tab === "INSTAGRAM" && (
              <div className="platform-panel">
                <div className="platform-panel-head">
                  <label className={`check-row${accounts.INSTAGRAM.length === 0 ? " check-row-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={toInstagram}
                      disabled={accounts.INSTAGRAM.length === 0}
                      onChange={(e) => setToInstagram(e.target.checked)}
                    />
                    <span>Publish to Instagram as a Reel</span>
                  </label>

                  <label className="inline-actions">
                    <span className="field-label">Account</span>
                    {accounts.INSTAGRAM.length === 0 ? (
                      <a href="/accounts">Connect an Instagram account first</a>
                    ) : (
                      <select className="select select-inline" value={igAccountId} onChange={(e) => setIgAccountId(e.target.value)}>
                        {accounts.INSTAGRAM.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName}
                            {a.problem ? " (login needs reconnecting)" : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                </div>

                {accounts.INSTAGRAM.find((a) => a.id === igAccountId)?.problem && (
                  <p role="alert" className="alert alert-error">
                    {accounts.INSTAGRAM.find((a) => a.id === igAccountId)?.problem} Reconnect it on the Accounts page.
                  </p>
                )}

                <p className="field-hint">
                  Reels: MP4 or MOV up to 300 MB, 3 seconds to 15 minutes, 9:16 recommended, index (moov) at the start of the file. The
                  hashtags go inside the caption.
                </p>

                <label className="field">
                  <span className="field-label">
                    <span>Caption</span>
                    <Counter value={versions.INSTAGRAM.caption} max={LIMITS.instagram.caption} />
                  </span>
                  <textarea
                    className="textarea"
                    rows={6}
                    value={versions.INSTAGRAM.caption}
                    onChange={(e) => patch("INSTAGRAM", { caption: e.target.value })}
                  />
                </label>
              </div>
            )}

            {tab === "TIKTOK" && (
              <div className="platform-panel">
                <div className="platform-panel-head">
                  <label className={`check-row${accounts.TIKTOK.length === 0 ? " check-row-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={toTiktok}
                      disabled={accounts.TIKTOK.length === 0}
                      onChange={(e) => setToTiktok(e.target.checked)}
                    />
                    <span>Publish to TikTok</span>
                  </label>

                  <label className="inline-actions">
                    <span className="field-label">Account</span>
                    {accounts.TIKTOK.length === 0 ? (
                      <a href="/accounts">Connect a TikTok account first</a>
                    ) : (
                      <select className="select select-inline" value={ttAccountId} onChange={(e) => setTtAccountId(e.target.value)}>
                        {accounts.TIKTOK.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName}
                            {a.problem ? " (login needs reconnecting)" : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                </div>

                {selectedTikTokAccount?.problem && (
                  <p role="alert" className="alert alert-error">
                    <span>
                      {selectedTikTokAccount.problem} <a href="/accounts">Reconnect on Accounts</a>
                    </span>
                  </p>
                )}

                {toTiktok && ttLoading && <p className="alert alert-info">Loading TikTok creator info...</p>}

                {toTiktok && ttInfoError && (
                  <p role="alert" className="alert alert-error">
                    <span>
                      {ttInfoError} {ttReauthRequired && <a href="/accounts">Reconnect TikTok</a>}
                    </span>
                  </p>
                )}

                {toTiktok && ttInfo && (
                  <div className="tiktok-creator-card">
                    {ttInfo.creatorAvatarUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={ttInfo.creatorAvatarUrl} alt="" width={40} height={40} className="tiktok-avatar" />
                    )}
                    <div>
                      <div className="tiktok-creator-name">
                        {ttInfo.creatorNickname || (ttInfo.creatorUsername ? `@${ttInfo.creatorUsername}` : selectedTikTokAccount?.displayName)}
                        {ttInfo.creatorNickname && ttInfo.creatorUsername && (
                          <span className="tiktok-creator-handle"> (@{ttInfo.creatorUsername})</span>
                        )}
                      </div>
                      {ttInfo.maxVideoPostDurationSec !== null && (
                        <div className="tiktok-creator-meta">
                          Max video duration: {formatDuration(ttInfo.maxVideoPostDurationSec)}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="radio-group" role="radiogroup" aria-label="TikTok publish mode">
                  <label className="check-row">
                    <input type="radio" checked={ttMode === "direct"} onChange={() => setTtMode("direct")} />
                    <span>Direct Post</span>
                  </label>
                  <label className="check-row">
                    <input type="radio" checked={ttMode === "inbox"} onChange={() => setTtMode("inbox")} />
                    <span>Inbox (Draft)</span>
                  </label>
                </div>

                <label className="field">
                  <span className="field-label">
                    <span>Caption</span>
                    <Counter value={versions.TIKTOK.caption} max={LIMITS.tiktok.caption} />
                  </span>
                  <textarea
                    className="textarea"
                    rows={5}
                    value={versions.TIKTOK.caption}
                    onChange={(e) => patch("TIKTOK", { caption: e.target.value })}
                  />
                </label>

                {ttMode === "inbox" ? (
                  <p className="field-hint">
                    Inbox mode sends the video to your TikTok app drafts without caption or privacy settings. You can copy the caption above
                    from the post status page once uploaded.
                  </p>
                ) : (
                  toTiktok && (
                    <div className="stack-md">
                      <label className="field">
                        <span className="field-label">Privacy</span>
                        <select
                          className="select select-inline"
                          value={ttPrivacy}
                          onChange={(e) => setTtPrivacy(e.target.value)}
                          disabled={!ttInfo}
                        >
                          <option value="">-- Select privacy --</option>
                          {(ttInfo?.privacyLevelOptions ?? []).map((opt) => {
                            const blocked = brandedContentActive && opt === "SELF_ONLY";
                            return (
                              <option key={opt} value={opt} disabled={blocked}>
                                {PRIVACY_LABELS[opt] ?? opt}
                                {blocked ? " — unavailable for Branded content" : ""}
                              </option>
                            );
                          })}
                        </select>
                      </label>

                      <fieldset className="fieldset-card">
                        <legend>Interactions</legend>
                        <label className={`check-row${!ttInfo || ttInfo.commentDisabled ? " check-row-disabled" : ""}`}>
                          <input
                            type="checkbox"
                            checked={ttAllowComment && !ttInfo?.commentDisabled}
                            disabled={!ttInfo || ttInfo.commentDisabled}
                            onChange={(e) => setTtAllowComment(e.target.checked)}
                          />
                          <span>
                            Allow Comment{" "}
                            {ttInfo?.commentDisabled && <span className="field-hint">(disabled in creator settings)</span>}
                          </span>
                        </label>
                        <label className={`check-row${!ttInfo || ttInfo.duetDisabled ? " check-row-disabled" : ""}`}>
                          <input
                            type="checkbox"
                            checked={ttAllowDuet && !ttInfo?.duetDisabled}
                            disabled={!ttInfo || ttInfo.duetDisabled}
                            onChange={(e) => setTtAllowDuet(e.target.checked)}
                          />
                          <span>
                            Allow Duet {ttInfo?.duetDisabled && <span className="field-hint">(disabled in creator settings)</span>}
                          </span>
                        </label>
                        <label className={`check-row${!ttInfo || ttInfo.stitchDisabled ? " check-row-disabled" : ""}`}>
                          <input
                            type="checkbox"
                            checked={ttAllowStitch && !ttInfo?.stitchDisabled}
                            disabled={!ttInfo || ttInfo.stitchDisabled}
                            onChange={(e) => setTtAllowStitch(e.target.checked)}
                          />
                          <span>
                            Allow Stitch{" "}
                            {ttInfo?.stitchDisabled && <span className="field-hint">(disabled in creator settings)</span>}
                          </span>
                        </label>
                      </fieldset>

                      <fieldset className="fieldset-card">
                        <legend>Commercial content</legend>
                        <label className="check-row-top">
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
                          />
                          <span>Commercial content disclosure (promote yourself, a brand or a third party)</span>
                        </label>

                        {ttCommercial && (
                          <div className="sub-options">
                            <label className="check-row-top">
                              <input
                                type="checkbox"
                                checked={ttBrandOrganic}
                                onChange={(e) => setTtBrandOrganic(e.target.checked)}
                              />
                              <span>
                                <strong>Your brand</strong>{" "}
                                <span className="field-hint">(promotes your own business or product)</span>
                              </span>
                            </label>
                            <label className="check-row-top">
                              <input
                                type="checkbox"
                                checked={ttBrandContent}
                                onChange={(e) => {
                                  const next = e.target.checked;
                                  setTtBrandContent(next);
                                  if (next && ttPrivacy === "SELF_ONLY") setTtPrivacy("");
                                }}
                              />
                              <span>
                                <strong>Branded content</strong>{" "}
                                <span className="field-hint">(promotes a third party; cannot be private / Only me)</span>
                              </span>
                            </label>
                            {!ttBrandOrganic && !ttBrandContent && (
                              <p className="field-hint">Select at least one commercial disclosure option to continue.</p>
                            )}
                            {(ttBrandOrganic || ttBrandContent) && (
                              <p className="field-hint">
                                {ttBrandContent
                                  ? "Your video will be labeled as Paid partnership."
                                  : "Your video will be labeled as Promotional content."}
                              </p>
                            )}
                          </div>
                        )}
                      </fieldset>

                      <div className="consent-box">
                        <label className="check-row-top">
                          <input type="checkbox" checked={ttConsent} onChange={(e) => setTtConsent(e.target.checked)} />
                          <span>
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
                          </span>
                        </label>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {tab === "THREADS" && (
              <div className="platform-panel">
                <div className="platform-panel-head">
                  <label className={`check-row${accounts.THREADS.length === 0 ? " check-row-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={toThreads}
                      disabled={accounts.THREADS.length === 0}
                      onChange={(e) => setToThreads(e.target.checked)}
                    />
                    <span>Publish to Threads</span>
                  </label>

                  <label className="inline-actions">
                    <span className="field-label">Account</span>
                    {accounts.THREADS.length === 0 ? (
                      <a href="/accounts">Connect a Threads account first</a>
                    ) : (
                      <select className="select select-inline" value={thAccountId} onChange={(e) => setThAccountId(e.target.value)}>
                        {accounts.THREADS.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName}
                            {a.problem ? " (login needs reconnecting)" : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                </div>

                {accounts.THREADS.find((a) => a.id === thAccountId)?.problem && (
                  <p role="alert" className="alert alert-error">
                    {accounts.THREADS.find((a) => a.id === thAccountId)?.problem} Reconnect it on the Accounts page.
                  </p>
                )}

                <p className="field-hint">
                  Threads video: MP4 or MOV up to 1 GB and 5 minutes. Publishing video on Threads uses <code>MEDIA_PUBLIC_URL</code> (temporary
                  HTTPS link via <code>apps/media</code>). Hashtags go inside the text (up to 500 characters / UTF-8 bytes).
                </p>

                <label className="field">
                  <span className="field-label">
                    <span>Text</span>
                    <ByteCounter value={versions.THREADS.caption} max={LIMITS.threads.caption} />
                  </span>
                  <textarea
                    className="textarea"
                    rows={5}
                    value={versions.THREADS.caption}
                    onChange={(e) => patch("THREADS", { caption: e.target.value })}
                  />
                </label>
              </div>
            )}

            {tab === "FACEBOOK" && (
              <div className="platform-panel">
                <div className="platform-panel-head">
                  <label className={`check-row${accounts.FACEBOOK.length === 0 ? " check-row-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={toFacebook}
                      disabled={accounts.FACEBOOK.length === 0}
                      onChange={(e) => setToFacebook(e.target.checked)}
                    />
                    <span>Publish to Facebook Page</span>
                  </label>

                  <label className="inline-actions">
                    <span className="field-label">Page</span>
                    {accounts.FACEBOOK.length === 0 ? (
                      <a href="/accounts">Connect a Facebook Page first</a>
                    ) : (
                      <select className="select select-inline" value={fbAccountId} onChange={(e) => setFbAccountId(e.target.value)}>
                        {accounts.FACEBOOK.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName}
                            {a.problem ? " (login needs reconnecting)" : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                </div>

                {accounts.FACEBOOK.find((a) => a.id === fbAccountId)?.problem && (
                  <p role="alert" className="alert alert-error">
                    {accounts.FACEBOOK.find((a) => a.id === fbAccountId)?.problem} Reconnect it on the Accounts page.
                  </p>
                )}

                <div className="radio-group-col">
                  <label className="check-row">
                    <input type="radio" checked={fbFormat === "reel"} onChange={() => setFbFormat("reel")} />
                    <span>Reel (up to 90s)</span>
                  </label>
                  <label className="check-row">
                    <input type="radio" checked={fbFormat === "video"} onChange={() => setFbFormat("video")} />
                    <span>
                      Page Video (over 90s — uses <code>MEDIA_PUBLIC_URL</code>)
                    </span>
                  </label>
                </div>

                <p className="field-hint">
                  Reels: 3 to 90 seconds, up to 30 per 24h (hybrid upload via <code>rupload</code> or <code>MEDIA_PUBLIC_URL</code>). Page Videos
                  (&gt; 90s) require <code>MEDIA_PUBLIC_URL</code>.
                </p>

                <label className="field">
                  <span className="field-label">
                    <span>Title (optional)</span>
                    <Counter value={fbTitle} max={255} />
                  </span>
                  <input className="input" value={fbTitle} onChange={(e) => setFbTitle(e.target.value)} />
                </label>

                <label className="field">
                  <span className="field-label">
                    <span>Caption</span>
                    <Counter value={versions.FACEBOOK.caption} max={LIMITS.facebook.caption} />
                  </span>
                  <textarea
                    className="textarea"
                    rows={6}
                    value={versions.FACEBOOK.caption}
                    onChange={(e) => patch("FACEBOOK", { caption: e.target.value })}
                  />
                </label>
              </div>
            )}
          </section>

          <section className="step-card">
            <div className="step-header">
              <span className="step-number" aria-hidden="true">4</span>
              <h2>When and cleanup</h2>
            </div>

            <div className="radio-group">
              <label className="check-row">
                <input type="radio" checked={when === "now"} onChange={() => setWhen("now")} />
                <span>Publish now</span>
              </label>

              <label className="check-row">
                <input type="radio" checked={when === "schedule"} onChange={() => setWhen("schedule")} />
                <span>Schedule</span>
              </label>

              <input
                type="datetime-local"
                className="input input-datetime"
                disabled={when !== "schedule"}
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
            </div>

            <div className="field">
              <span className="field-label">Delete the video file after publishing</span>
              <div className="cleanup-row">
                <select
                  className="select select-inline"
                  value={cleanup}
                  onChange={(e) => setCleanup(e.target.value as typeof cleanup)}
                >
                  <option value="NOW">right away</option>
                  <option value="AFTER_DAYS">after N days</option>
                  <option value="NEVER">never</option>
                </select>
                {cleanup === "AFTER_DAYS" && (
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={cleanupDays}
                    onChange={(e) => setCleanupDays(Number(e.target.value))}
                    className="input input-number-sm"
                  />
                )}
              </div>
            </div>

            {toThreads && threadsError && <p className="alert alert-warning">{threadsError}</p>}
            {toTiktok && tiktokValidationError && <p className="alert alert-warning">TikTok: {tiktokValidationError}</p>}

            <div className="publish-bar">
              <button type="button" className="btn btn-primary" onClick={publish} disabled={!canPublish}>
                {when === "now" ? "Publish" : "Schedule"}
              </button>
            </div>
          </section>
        </>
      )}

      {error && (
        <p role="alert" className="alert alert-error">
          {error}
        </p>
      )}
    </div>
  );
}
