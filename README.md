English | [Português (Brasil)](./README.pt-BR.md)

# Fanout

![CI](https://github.com/Giovani-fr/Fanout/actions/workflows/ci.yml/badge.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL & Prisma](https://img.shields.io/badge/PostgreSQL-Prisma-2D3748?logo=postgresql&logoColor=white)
![Redis & BullMQ](https://img.shields.io/badge/Redis-BullMQ-DC382D?logo=redis&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-10B981)

Self-hosted video publishing hub built for creators who want to upload a video **once**, tailor titles, captions, and hashtags for each network, and publish or schedule to **YouTube**, **Instagram Reels**, **TikTok**, **Threads**, and **Facebook Page** from a single screen.

Publishing a single short-form video across five networks normally means repeating the same upload five times, fighting incompatible character/byte ceilings, or handing your OAuth tokens to a recurring-fee SaaS tool. **Fanout** eliminates that trade-off: the entire stack runs on your own machine or VPS via Docker Compose, encrypts every OAuth credential at rest with **AES-256-GCM**, handles platform-specific upload protocols in background queues, and keeps you free of vendor lock-in.

---

## Table of Contents

- [How Fanout Works End-to-End](#how-fanout-works-end-to-end)
- [Architecture](#architecture)
- [5-Platform Matrix & Real-World Production Quirks](#5-platform-matrix--real-world-production-quirks)
- [TikTok Integration & Two-Stage Production Approval](#tiktok-integration--two-stage-production-approval)
- [Step-by-Step Setup Guide](#step-by-step-setup-guide)
- [Security, Reliability & Testing](#security-reliability--testing)
- [How I Used AI](#how-i-used-ai)
- [Monorepo Structure & Documentation Index](#monorepo-structure--documentation-index)
- [License](#license)

---

## How Fanout Works End-to-End

Every publication follows a five-stage pipeline designed so large files never sit in RAM and a transient failure on one network never blocks the others:

1. **Resumable chunked browser upload (5 MB chunks):** The browser streams the video to `apps/web` in 5 MB `Content-Range` slices (staying safely below Next.js middleware's 10 MB body buffer). The file is written once to the shared `/data/uploads` volume and can resume from the last confirmed byte offset if the connection drops.
2. **Per-platform text adaptation:** From a single base title, description, and hashtag list, Fanout generates platform-ready copy using free, deterministic templates by default — or optional Claude API rewriting when `ANTHROPIC_API_KEY` is configured (with automatic fallback to templates on any error). Every output passes through `clampVersions` to enforce real platform limits on characters, hashtags, and UTF-8 bytes (including grapheme-safe truncation at 500 UTF-8 bytes for Threads via `Intl.Segmenter`).
3. **Independent BullMQ/Redis queuing per target:** Submitting a post saves one target row per selected platform and enqueues an independent BullMQ job per target (immediate or delayed for scheduled publishing). Each job claims its target atomically in PostgreSQL (`UPLOADING`) so duplicate workers or retries can never double-post.
4. **Protocol-specific worker execution with retries & resume:** `apps/worker` streams the video directly from disk using each platform's native upload protocol (resumable chunks for YouTube and TikTok, pull-based `video_url` via `apps/media` or binary `rupload` for Meta). Remote container/session references (`remoteRef`) are persisted before polling so retries resume in-place instead of restarting uploads; network/5xx failures back off exponentially, and YouTube daily quota errors defer automatically until midnight Pacific Time.
5. **Safe automatic disk cleanup:** Once **every** selected target reaches `PUBLISHED`, Fanout applies `CLEANUP_POLICY` (`now`, `after_days` — default 7 days via an hourly sweep — or `never`). If any target failed, the video stays on disk so you can retry without re-uploading. Every deletion validates the canonical path inside `UPLOAD_DIR` to prevent path traversal.

---

## Architecture

```mermaid
flowchart LR
    Client["Browser / Creator"] --> Proxy["Reverse Proxy / HTTPS (Caddy or existing proxy)"]
    Proxy --> Web["web (Next.js 15 UI & API)"]
    Proxy --> Media["media (read-only temp server: /media/:token & /robots.txt)"]

    Web --> PG[("PostgreSQL 16 (Prisma + AES-256-GCM tokens)")]
    Web --> Redis[("Redis 7 (BullMQ queue & temp media grants)")]
    Web --> Vol[("uploads volume (/data/uploads)")]

    Media -. "read-only mount" .-> Vol
    Media --> Redis

    Redis --> Worker["worker (Node.js / BullMQ processor)"]
    Worker --> PG
    Worker --> Vol

    Worker --> YT["YouTube Data API v3"]
    Worker --> IG["Instagram Graph API"]
    Worker --> TT["TikTok Content Posting API v2"]
    Worker --> TH["Meta Threads API"]
    Worker --> FB["Facebook Graph / Reels API"]
```

### Services & Responsibilities

| Service | Runtime / Image | Network Exposure | Responsibility |
|---|---|---|---|
| **`web`** | Next.js 15 (Node 22) | Local `WEB_PORT` (default `3000`); behind proxy in prod | Creator UI, public compliance routes (`/`, `/terms`, `/privacy`), session auth, OAuth callbacks, 5 MB chunked uploads, Prisma migrations on boot, and post/account APIs. |
| **`worker`** | Node.js 22 / BullMQ | Internal Docker network only (no host ports) | Consumes per-target publish jobs, streams videos from `/data/uploads` to platform APIs, rotates/refreshes OAuth tokens, runs 2×/day token health checks, and executes hourly media cleanup. |
| **`media`** | Minimal Node.js 22 HTTP server | Loopback `127.0.0.1:3100` locally; `/media/*` & `/robots.txt` via proxy in prod | Serves short-lived, unguessable `/media/<token>` download links (with HTTP `Range` support) and `/robots.txt` for Meta's asynchronous video pull fetchers. |
| **`postgres`** | `postgres:16-alpine` | Internal Docker network only | Primary relational store via Prisma: posts, per-platform targets, upload state, `remoteRef` checkpoints, and AES-256-GCM encrypted OAuth tokens. |
| **`redis`** | `redis:7-alpine` (`--appendonly yes`) | Internal Docker network only | BullMQ job queue (immediate, delayed, and retry queues) plus atomic, TTL-bound temporary grants for `apps/media`. |
| **Reverse Proxy** | `caddy:2-alpine` or existing proxy | Public ports `80` / `443` in prod | Terminates HTTPS, disables upload body cap (`max_size 0`), routes `/media/*` and `/robots.txt` directly to `media:3100` without gzip, and proxies everything else to `web:3000`. |

### Why `apps/media` Is Isolated and Read-Only

Meta's asynchronous video ingestion — required for **Threads** (`video_url`), **Facebook Page Videos > 90s** (`file_url`), and strongly preferred for **Instagram Reels** (`video_url`) — pulls the video from a public HTTPS URL. Rather than exposing the main web application or handing out static file paths, Fanout isolates that surface into a dedicated `apps/media` container:

- **Zero credentials & zero database access:** `apps/media` does **not** load `.env` secrets and receives no `DATABASE_URL` — only `REDIS_URL` and `UPLOAD_DIR`.
- **Read-only volume mount:** `/data/uploads` is mounted `:ro`, so even a compromised handler cannot modify or delete media.
- **Capability-based short-lived tokens:** every `/media/<token>` link uses a 32-byte URL-safe random token stored in Redis with strict TTL (`MEDIA_TOKEN_TTL_MINUTES`, default `60`), a request cap (`MEDIA_TOKEN_MAX_REQUESTS`, default `30`, enforced atomically via Lua across `GET`, `HEAD`, and `Range`), and immediate revocation as soon as Meta finishes downloading or fails terminally.
- **Safe local tunneling:** locally, `media` binds strictly to `127.0.0.1:3100`, allowing a tunnel (e.g., `cloudflared tunnel --url http://localhost:3100`) to expose only temporary video grants without exposing the admin UI on port `3000`.

---

## 5-Platform Matrix & Real-World Production Quirks

| Platform | OAuth & Token Lifecycle | Upload Protocol | Production Limits & Handled Quirks | Validation Status |
|---|---|---|---|---|
| **YouTube** | Google OAuth 2.0 (`youtube.upload`, `youtube.readonly`). Long-lived refresh token once the OAuth consent screen is set to **In production** (avoids the 7-day Testing expiry). | Direct resumable chunked upload (8 MB chunks via YouTube Data API v3; queries received byte range on resume). | Title `<= 100` chars; description `<= 5,000` bytes; default bucket of `100` uploads/day (resets midnight Pacific Time, DST-aware); explicit `privacyStatus` always sent (`Public` default in UI, persisted in `localStorage`; `YOUTUBE_DEFAULT_PRIVACY` fallback). | Validated end-to-end |
| **Instagram Reels** | Meta Unified Login (`META_APP_ID`/`SECRET` + `INSTAGRAM_CONFIG_ID` → non-expiring System-User Access Token, health-checked 2×/day). Requires Business/Creator IG account + Business Portfolio. | **`video_url` via `apps/media` by default** when `MEDIA_PUBLIC_URL` is set (`auto` and `rupload` opt-in; automatic fallback to `rupload` if `MEDIA_PUBLIC_URL` is unset), with `remoteRef` container resume. | MP4/MOV `<= 300 MB`, 3s–15 min, caption `<= 2,200` chars; pre-checks `moov` faststart atom (+ optional `ffprobe`); works around Meta's `rupload` `HTTP 400 ProcessingFailedError` and `subcode 2207065` on `video_url` status polling. | Validated end-to-end |
| **TikTok** | Login Kit v2 Web (`user.info.basic`, `video.publish`, `video.upload`). 24h access token + **atomic** `refresh_token` rotation persisted immediately in PostgreSQL. | Direct chunked **`FILE_UPLOAD`** (`PUT` to `upload_url` with `Content-Range`, 5–64 MB chunks, final chunk up to 128 MB via `Math.floor`; no tunnel or `apps/media` required). Supports **Direct Post** and **Inbox (Draft)**. | Caption `<= 2,200` UTF-16 chars; live `creator_info` query before posting; all 6 mandatory Direct Post UX guidelines implemented; Inbox capped at 5 pending shares/24h; Production public Direct Post requires 2 separate approvals (see below). | Production App Review approved; Inbox/Draft live on public accounts; Direct Post Audit under review |
| **Threads** | Meta Threads OAuth (`threads.net` / `graph.threads.net`, separate `THREADS_APP_ID`/`SECRET`, scopes `threads_basic`, `threads_content_publish`). 60-day long-lived token auto-refreshed when `<= 7` days remain. | Public HTTPS `video_url` via `apps/media` → container status polling → `threads_publish` → best-effort `permalink` fetch. | MP4/MOV `<= 1 GB`, `<= 5 min`, 250 posts/24h; **strict 500 UTF-8 byte & 500 char ceiling** across title + description + up to 5 hashtags using grapheme-safe `Intl.Segmenter` truncation (never splits multi-byte emojis or accents). | Validated end-to-end |
| **Facebook Page** | Meta Graph API (`META_APP_ID`/`SECRET`, optional `FACEBOOK_CONFIG_ID` for Login for Business, or standard Page scopes). Produces non-expiring Page Access Tokens per Page, health-checked 2×/day. | **Reels (3s–90s):** binary `rupload` by default (`FACEBOOK_UPLOAD_MODE=rupload`; `auto`/`url` opt-in for custom domains). **Page Videos (> 90s):** `graph-video` `file_url` via `apps/media`. | Reels 3s–90s (30/24h), Page Videos > 90s, caption `<= 2,200` chars, optional title `<= 255` chars; avoids Meta's `HTTP 422 / 403 Restricted by robots.txt` block on quick tunnel URLs (`*.trycloudflare.com`) by defaulting Reels to direct binary `rupload`. | Validated end-to-end (Reels) |

### Production Pitfalls Solved in Code

- **Instagram `video_url` vs `rupload`:** Meta's synchronous `rupload.facebook.com` endpoint fails on larger Reels (and intermittently even on smaller files) with `HTTP 400: Request processing failed` (`ProcessingFailedError`). Fanout therefore defaults to asynchronous `video_url` via `apps/media` whenever `MEDIA_PUBLIC_URL` is configured, saving `remoteRef` so interrupted jobs resume straight from container polling or `media_publish` (and gracefully handling `code 100 / subcode 2207065`, where Meta rejects `video_status` on `video_url` containers).
- **Meta error separation (`code 190` vs `code 100`):** Across Instagram, Threads, and Facebook, Meta uses `type: "OAuthException"` both for invalid/expired tokens (`code 190`) and for ordinary parameter/validation errors (`code 100`). All three Meta adapters classify **only** HTTP `401` or `code 190` as `reauth_required`, so parameter errors never falsely flag a healthy account as disconnected.
- **Threads 500-byte UTF-8 ceiling with `Intl.Segmenter`:** Accented characters take 2 bytes and emojis take 4 bytes in UTF-8. `truncateBytes` and `withHashtagsBytes` measure the full final text (including hashtags) against both `<= 500` UTF-8 bytes and `<= 500` characters, iterating whole grapheme clusters via `Intl.Segmenter` and backtracking to word boundaries so words and emojis are never corrupted.
- **Facebook Reels `rupload` default vs Page Videos `file_url`:** In real-world runs, Facebook's `file_url` fetcher rejected `*.trycloudflare.com` URLs with `HTTP 422 / 403 Restricted by robots.txt.` before ever reaching `apps/media`, even with `GET /robots.txt -> 200 Allow: /media/`. Defaulting `FACEBOOK_UPLOAD_MODE` to `rupload` lets Reels publish directly via binary upload without needing a tunnel, while `auto`/`url` remain available for custom VPS domains and Page Videos (> 90s) continue using `graph-video` with `file_url`.
- **TikTok chunked `FILE_UPLOAD` with zero tunnel dependency:** Uploading directly to TikTok's signed `upload_url` via `PUT` + `Content-Range` (without sending an `Authorization` header on chunk PUTs) avoids `PULL_FROM_URL` domain verification and keeps TikTok completely independent of `apps/media`.

---

## TikTok Integration & Two-Stage Production Approval

### Current Status (Transparent)

| Stage / Capability | Status | Practical Impact |
|---|---|---|
| **App Review (Production)** | **Approved** | `Login Kit` + `Content Posting API` live in Production with scopes `user.info.basic`, `video.publish`, and `video.upload`. |
| **Inbox (Draft) Mode (`video.upload`)** | **Live in Production** | Works today on **public** accounts via direct `FILE_UPLOAD` (`/v2/post/publish/inbox/video/init/`), delivering the video straight to TikTok mobile drafts alongside a **Copy TikTok caption** button. |
| **Direct Post Audit (`video.publish`)** | **Under review** | Separate audit submitted to TikTok. Until approved, TikTok's API restricts Direct Post on public accounts with `unaudited_client_can_only_post_to_private_accounts`. |

### What Official Docs Rarely Make Clear: Two Separate Approvals

Shipping public Direct Post on TikTok requires passing **two distinct review gates** in TikTok for Developers:

1. **Stage 1 — App Review (Production):**
   - Requires domain ownership verification under **URL properties** (DNS TXT record or URL Prefix).
   - Requires a **public landing page at `/`** (redirecting `/` straight to `/login` causes rejections) plus publicly reachable **`/terms`** and **`/privacy`** pages over HTTPS — all built directly into Fanout without exposing private data.
   - Under **Platforms**, enable **only `Web`** — checking `Desktop` forces `localhost` / `127.0.0.1` in the Redirect URI and breaks Web OAuth on a production domain.
   - Requires a 1024×1024 app icon, clear scope justification, and a complete end-to-end **Sandbox demo video** showing Login Kit OAuth and the posting UI.
2. **Stage 2 — Separate Direct Post Audit (`Products → Content Posting API → Direct Post → Apply`):**
   - Passing Stage 1 moves your app to Production, **not** out of unaudited Direct Post mode. You must separately click **`Apply`** inside **Products → Content Posting API → Direct Post**.
   - While this second audit is pending, TikTok's backend rejects Direct Post on public accounts with `unaudited_client_can_only_post_to_private_accounts` (allowing only `SELF_ONLY` on a private account), while **Inbox (Draft)** already works normally on public accounts in Production.
   - **Zero-change activation:** the moment TikTok approves the Direct Post audit, public Direct Post (`PUBLIC_TO_EVERYONE`) begins working automatically with **no code changes and no new credentials**.

### All 6 Mandatory TikTok UX Guidelines Implemented

Fanout's `/posts/new` form enforces every TikTok Direct Post UX rule on both the frontend and backend (`apps/web/src/lib/tiktok-fields.ts`), keeping TikTok completely isolated from the unified YouTube visibility selector:

1. **Real-time `creator_info` pre-check:** Queries `/api/tiktok/creator-info` (`POST /v2/post/publish/creator_info/query/`) whenever TikTok is selected, displaying the connected creator's nickname/avatar, enforcing `max_video_post_duration_sec`, and blocking submission if the creator's daily posting limit is reached.
2. **No pre-selected `Privacy` value:** The privacy dropdown is populated dynamically from `privacy_level_options` and always starts empty (`-- Select privacy --`) so the creator must make an explicit choice.
3. **Interactions unchecked by default & account-aware:** **Allow Comment**, **Allow Duet**, and **Allow Stitch** always start unchecked and are disabled whenever `creator_info` reports them unavailable on the creator's account.
4. **Commercial content disclosure with `SELF_ONLY` guard:** Starts disabled; turning it on reveals **Your brand** (`brand_organic_toggle`) and **Branded content** (`brand_content_toggle`), requiring at least one selection and automatically blocking/clearing **Only me (private)** (`SELF_ONLY`) when **Branded content** is enabled.
5. **Dynamic legal consent declaration:** Requires an explicit confirmation checkbox whose text updates dynamically — *"By posting, you agree to TikTok's Music Usage Confirmation."* by default, switching to *"By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."* whenever **Branded content** is selected.
6. **Clear processing feedback & unaltered media:** Never injects watermarks or mandatory overlays, keeps pre-filled captions fully editable, displays upload progress and live status polling through `PUBLISH_COMPLETE` or `SEND_TO_USER_INBOX`, and informs the creator clearly while TikTok processes the video.

---

## Step-by-Step Setup Guide

### Prerequisites

- **Docker** and **Docker Compose** (v2)
- **Node.js 22+** recommended (`>=20` minimum in `package.json`, Docker images run `node:22-bookworm-slim`) for generating password hashes, local development, and running the test suite

### Quick Start (Local)

1. **Clone the repository and create your `.env` file:**
   ```bash
   git clone https://github.com/Giovani-fr/Fanout.git
   cd Fanout
   cp .env.example .env
   ```

2. **Install dependencies and generate your admin password hash interactively:**
   ```bash
   npm install
   npm run hash-password
   ```
   `hash-password` prompts with masked input, encodes the bcrypt hash in base64 (so `$` characters never break Docker or dotenv parsing), and writes `ADMIN_PASSWORD_HASH` directly to `.env`.

3. **Generate encryption and session secrets, and set `POSTGRES_PASSWORD`:**
   ```bash
   openssl rand -base64 48   # paste into SESSION_SECRET
   openssl rand -base64 32   # paste into TOKEN_ENCRYPTION_KEY
   ```
   Set a strong `POSTGRES_PASSWORD` in `.env` and update the matching password inside `DATABASE_URL`. Back up `TOKEN_ENCRYPTION_KEY` in a password manager — losing it makes encrypted tokens in PostgreSQL unreadable.

4. **Configure credentials for at least one platform** in `.env` (see [Connecting Platforms](#connecting-platforms) below).

5. **Build and start the stack:**
   ```bash
   docker compose up -d --build
   ```
   Prisma migrations run automatically when `web` boots.

6. **Verify health and sign in:**
   ```bash
   curl http://localhost:3000/api/health
   # {"status":"ok","service":"web"}
   ```
   Open `http://localhost:3000`, sign in via `/login`, connect your accounts under **Accounts**, and publish your first video under **New post**.

### Production Deployment (HTTPS)

#### Option A: Standalone VPS with Caddy (`docker-compose.prod.yml`)

1. Point your DNS A/AAAA record (e.g., `fanout.example.com`) to your VPS and allow inbound ports `80` and `443`.
2. In `.env`, configure:
   ```env
   APP_DOMAIN=fanout.example.com
   APP_URL=https://fanout.example.com
   MEDIA_PUBLIC_URL=https://fanout.example.com
   ```
   Update every active `*_REDIRECT_URI` to `https://fanout.example.com/api/oauth/<platform>/callback` and register those URLs in the corresponding developer portals.
3. Start the production stack (adds Caddy with automatic HTTPS, sets `SESSION_COOKIE_SECURE=true`, and removes host port bindings from `web` and `media`):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```

#### Option B: Behind an Existing Docker Reverse Proxy (`docker-compose.proxy.yml`)

If your VPS already runs Caddy, Traefik, or Nginx on a shared Docker network, set `PROXY_NETWORK` in `.env` (default `proxy`) and launch:

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml up -d --build
```

Only `web` (network alias `fanout-web`) and `media` (network alias `fanout-media`) join the external proxy network; `postgres`, `redis`, and `worker` stay strictly isolated on the internal network.

Example `Caddyfile` block:

```caddyfile
fanout.example.com {
	# Allow large chunked video uploads (Fanout enforces MAX_UPLOAD_MB itself)
	request_body {
		max_size 0
	}

	# Route temporary media grants and robots.txt straight to apps/media WITHOUT gzip
	@media path /media/* /robots.txt
	handle @media {
		reverse_proxy fanout-media:3100
	}

	handle {
		encode gzip
		reverse_proxy fanout-web:3000
	}
}
```

> **Why `/media/*` and `/robots.txt` bypass `encode gzip`:** MP4/MOV video files are already compressed, and Meta's pull fetchers rely on exact `Content-Length` and byte-range (`Range` / `206 Partial Content`) responses. Keeping `/media/*` and `/robots.txt` in a dedicated `handle @media` block without compression preserves byte-exact video streaming while keeping gzip enabled for the Next.js app.

### Connecting Platforms

Each platform's OAuth credentials live in `.env` and are activated individually:

- **YouTube:** Google Cloud Console → enable **YouTube Data API v3**, create a Web OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`), and publish the consent screen to **In production** to avoid 7-day token expiry.
- **Instagram Reels:** Meta Developer App (type **Business**, owned by a Business Portfolio) → **API setup with Unified login** (`META_APP_ID`, `META_APP_SECRET`, `INSTAGRAM_CONFIG_ID`, `INSTAGRAM_REDIRECT_URI`). Requires an HTTPS redirect URI and `MEDIA_PUBLIC_URL` for default `video_url` publishing.
- **TikTok:** TikTok for Developers → **Login Kit (Web only)** + **Content Posting API** (`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI`, optional `TIKTOK_PUBLISH_MODE=direct|inbox`). Requires an HTTPS redirect URI.
- **Threads:** Inside the same Meta app → add **Access the Threads API** (`THREADS_APP_ID`, `THREADS_APP_SECRET`, `THREADS_REDIRECT_URI`) plus `MEDIA_PUBLIC_URL` for video publishing.
- **Facebook Page:** Inside the same Meta app → Page permissions (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`) with optional `FACEBOOK_CONFIG_ID` and `FACEBOOK_REDIRECT_URI`. Reels work out of the box via `FACEBOOK_UPLOAD_MODE=rupload`; Page Videos (> 90s) require `MEDIA_PUBLIC_URL`.

For the full click-by-click setup checklist, see [docs/manual-steps.md](./docs/manual-steps.md) and [docs/platform-approvals.md](./docs/platform-approvals.md).

> **Optional AI text adaptation:** Leave `ANTHROPIC_API_KEY` empty to use deterministic templates for free. Set `ANTHROPIC_API_KEY` (and optionally `ANTHROPIC_MODEL`, default `claude-sonnet-5-5`) to enable Claude-powered per-platform rewriting with automatic template fallback and strict limit re-validation.

---

## Security, Reliability & Testing

### Security & Reliability Highlights

- **AES-256-GCM token encryption at rest:** Every OAuth access and refresh token is stored as `v1:<iv>:<tag>:<ciphertext>` encrypted with `TOKEN_ENCRYPTION_KEY`, using a fresh IV per write.
- **Hardened single-user auth:** Base64-encoded bcrypt password hash (`npm run hash-password`), **HMAC-SHA256** signed `httpOnly` session cookies with automatic sliding renewal past half of `SESSION_TTL_DAYS` (default 90 days), and in-memory brute-force throttling (5 failed attempts per 15 minutes).
- **OAuth state & lifecycle integrity:** Single-use signed `state` cookies validate every OAuth callback; TikTok's `refresh_token` rotates **atomically** in PostgreSQL so concurrent calls never reuse a revoked token; Threads 60-day tokens refresh proactively `<= 7` days before expiry; Instagram and Facebook tokens are health-checked twice daily.
- **Minimal blast radius for `apps/media`:** Read-only `/data/uploads` mount, no database or `.env` secrets, 32-byte random Redis tokens with TTL, atomic Lua request caps, redacted request logs (tokens are never logged), immediate revocation on completion/failure, and `/robots.txt` (`Allow: /media/`, `Disallow: /`).
- **Network & filesystem boundaries:** `postgres`, `redis`, and `worker` expose zero host ports. All cleanup routines verify canonical paths inside `UPLOAD_DIR` and never delete a video until every selected platform succeeds.
- **Resilient job execution:** Atomic target claim (`UPLOADING`), `remoteRef` resume checkpoints, exponential backoff retries, and DST-aware YouTube quota deferral until midnight Pacific Time.

### Running Validation & Tests

All automated tests run **100% locally** against fake HTTP servers and in-memory stores — they never call real YouTube, Meta, or TikTok APIs.

```bash
npm install
npm run typecheck
npm test --workspaces --if-present
npm run build
```

Verified automated test coverage across all 4 workspaces (**206 passing tests, 0 failures**):

| Workspace | Passing Tests | What Is Covered |
|---|---:|---|
| `@fanout/core` | 117 | All 5 platform adapters, OAuth/refresh/rotation, error classification (`code 190` vs `code 100`), chunked uploads & `remoteRef` resume, AES-256-GCM crypto, text adaptation & Threads 500-byte UTF-8 truncation, YouTube DST quota math, `moov` + `ffprobe` Reels validation, media token store |
| `@fanout/web` | 44 | Route middleware & public/protected access, HMAC session signing & sliding renewal, 5 MB chunked upload offsets & `Content-Range`, TikTok `creator_info` & 6 UX guideline validators, post input validation, safe post/file deletion |
| `@fanout/worker` | 27 | Job claiming & deduplication, quota deferral, retry backoff, token refresh/rotation & health sweeps, `now` / `after_days` / `never` cleanup policies & path traversal guards |
| `@fanout/media` | 18 | Tokenized `/media/<token>` streaming, `HEAD` & `Range`/`416` responses, request caps, TTL expiry, revocation, `/robots.txt`, redacted logging, path containment |

---

## How I Used AI

Fanout was built with AI coding assistants acting as an engineering pair, under strict human architectural ownership and real-world verification:

- **Author vs. AI responsibilities:** I defined the architecture (self-hosted Docker Compose monorepo, PostgreSQL/Prisma, Redis/BullMQ, network isolation for `apps/media`), security and testing rules (100% local fakes for automated tests, zero secrets committed to Git, end-to-end validation on a real VPS), and platform scope. AI assisted with API research, implementation, and unit test scaffolding — with every change reviewed and validated against live platform behavior.
- **Real AI mistakes, broken assumptions, and human corrections (verified in `git log`):**
  1. **Unanchored `.gitignore` rules (`uploads/` and `data/`):** Worked locally where the files already existed on disk, but silently kept `apps/web/src/app/api/uploads/**` out of Git, causing `404` on the first real deployment. Fixed by anchoring `/data/` and `/uploads/` to the repository root (`a78f1d0`).
  2. **Meta error classification & Instagram video polling:** The initial error mapper treated every `OAuthException` as an expired token (masking `code: 100` parameter errors and discarding `error_user_msg`), and status polling queried `video_status` on `video_url` containers (triggering `subcode 2207065`). Fixed by restricting `reauth_required` strictly to HTTP `401` / `code: 190` and removing `video_status` from `video_url` polling (`c826fed`, `ba45745`).
  3. **Media transport assumptions (`rupload` vs. `video_url` / `file_url`):** Real-world runs disproved the initial upload defaults: Instagram's synchronous `rupload` failed with `HTTP 400` on larger Reels and intermittently even on videos `<= 15 MB`, while Facebook's crawler blocked temporary tunnel URLs via `robots.txt`. Resolved by introducing the isolated `apps/media` service with `/robots.txt`, defaulting Facebook Reels to binary `rupload`, and defaulting Instagram to `video_url` whenever `MEDIA_PUBLIC_URL` is configured (`0e9b772`, `ed2389b`, `44f314c`, `7dd5370`).
  4. **Threads 500-byte UTF-8 ceiling:** The initial template adapter counted characters rather than UTF-8 bytes and exceeded 500 bytes on Portuguese captions containing accents and emojis. Fixed with grapheme-safe truncation via `Intl.Segmenter` enforcing both Unicode code points and UTF-8 bytes (`7dd5370`).
  5. **Root `/` redirect during TikTok App Review:** Redirecting `/` straight to `/login` caused an initial Website URL rejection during TikTok Production App Review. Rather than handing out a production password to external reviewers, I chose to serve a public landing page at `/` for unauthenticated visitors while keeping `/` as the authenticated Dashboard and leaving every private route locked behind session middleware (`8fae9a8`) — approved on resubmission.
  6. **Explicit scope discipline & audit freeze:** Kept the product strictly focused on video publishing (avoiding scope creep into static image/text posts) and froze changes to TikTok's UI and OAuth flow while the separate Direct Post Audit remains `Under review`, unifying only the controls for the other platforms (`7dd5370`).

---

## Monorepo Structure & Documentation Index

```text
.
├── .github/
│   └── workflows/
│       └── ci.yml           # GitHub Actions CI (typecheck, 206 local-fake tests & production build)
├── apps/
│   ├── web/                 # Next.js 15 App Router UI, auth, OAuth callbacks, chunked upload & post APIs
│   ├── worker/              # BullMQ publish processor, token refresh/health sweeps & safe cleanup
│   └── media/               # Isolated read-only HTTP server for /media/<token> & /robots.txt
├── packages/
│   └── core/                # Prisma schema/migrations, AES-256-GCM crypto, 5 platform adapters, text adaptation, Reels validator & quota math
├── scripts/
│   └── hash-password.mjs    # Interactive bcrypt + base64 password hash generator
├── docs/                    # ADRs, manual portal checklists, approval notes & real-test run logs
├── Caddyfile                # Standalone production HTTPS routing (disables gzip on /media/* & /robots.txt)
├── docker-compose.yml       # Local/base stack (web, worker, media, postgres, redis)
├── docker-compose.prod.yml  # Production override with standalone Caddy HTTPS
├── docker-compose.proxy.yml # Production override for an existing Docker reverse proxy
└── .env.example             # Documented environment variable reference
```

### Documentation Index

| Document | Purpose |
|---|---|
| [docs/decisions.md](./docs/decisions.md) | Architectural Decision Records (ADRs) and engineering rationale |
| [docs/manual-steps.md](./docs/manual-steps.md) | Step-by-step setup in Google Cloud, Meta Developers, and TikTok for Developers |
| [docs/platform-approvals.md](./docs/platform-approvals.md) | Platform quotas, token lifetimes, API limits, and approval requirements |
| [docs/audit-checklist.md](./docs/audit-checklist.md) | YouTube API quota extension and compliance audit checklist |
| [docs/tiktok-audit-checklist.md](./docs/tiktok-audit-checklist.md) | TikTok Direct Post UX guidelines, scope justification, and demo recording script |
| [docs/phase1-run-log.md](./docs/phase1-run-log.md) | Phase 1 acceptance run log (Auth + YouTube) |
| [docs/phase2-real-test.md](./docs/phase2-real-test.md) | Instagram Reels real-test script and verified findings |
| [docs/phase2-run-log.md](./docs/phase2-run-log.md) | Phase 2 acceptance run log (Instagram Reels) |
| [docs/phase3-real-test.md](./docs/phase3-real-test.md) | TikTok real-test script, Sandbox findings, and two-stage Production approvals |
| [docs/phase3-run-log.md](./docs/phase3-run-log.md) | Phase 3 acceptance run log (TikTok Sandbox & Inbox/Draft) |
| [docs/phase4-real-test.md](./docs/phase4-real-test.md) | Threads & Facebook Page real-test script and verified findings |
| [docs/phase4-run-log.md](./docs/phase4-run-log.md) | Phase 4 acceptance run log (Threads & Facebook Page) |

---

## License

MIT — see [LICENSE](./LICENSE).
