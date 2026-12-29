# Fanout

![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL & Prisma](https://img.shields.io/badge/PostgreSQL-Prisma-2D3748?logo=postgresql&logoColor=white)
![Redis & BullMQ](https://img.shields.io/badge/Redis-BullMQ-DC382D?logo=redis&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-10B981)

Self-hosted video publishing hub that lets a creator upload a video once, generate tailored copy per network, and publish or schedule to **YouTube**, **Instagram Reels**, **TikTok**, **Threads**, and **Facebook Page** from a single screen.

Everything runs on your own machine or VPS via Docker Compose, with encrypted OAuth credentials, background queues, resumable uploads, and zero required SaaS fees.

## Key Capabilities

- **Single upload, 5 platforms:** chunked, resumable browser upload (5 MB chunks) stored once on a shared volume and dispatched in parallel to selected networks.
- **Per-platform text adaptation:** free deterministic templates by default (or optional Claude API rewriting via `ANTHROPIC_API_KEY` with automatic template fallback), strictly enforcing every platform's character, UTF-8 byte, and hashtag limits — including word- and grapheme-safe 500-byte truncation for Threads.
- **Integrated publishing UX:** quick platform toggle chips with per-platform warning indicators, unified YouTube visibility selector (`Public` / `Unlisted` / `Private`, persisted in `localStorage`), copyable platform texts, and full compliance with TikTok's six mandatory Direct Post UX guidelines.
- **Reliable background execution:** BullMQ delayed scheduling, exponential backoff retries, YouTube daily quota deferral (auto-resumes after midnight Pacific Time), resumable remote containers (`remoteRef`), post deletion, and configurable post-publish video cleanup (`now` / `after N days` / `never`).
- **Public-ready compliance routes:** public landing page on `/` plus `/terms` and `/privacy` routes required by OAuth / platform App Reviews without exposing any authenticated data.

## Architecture

```mermaid
flowchart LR
    Client["Browser / Creator"] --> Proxy["Reverse Proxy / HTTPS<br/>(Caddy or existing proxy)"]
    Proxy --> Web["web<br/>(Next.js 15 UI & API)"]
    Proxy --> Media["media<br/>(read-only signed temp server<br/>/media/&lt;token&gt; + /robots.txt)"]

    Web --> PG[("PostgreSQL 16<br/>Prisma ORM<br/>AES-256-GCM tokens")]
    Web --> Redis[("Redis 7<br/>BullMQ queue &<br/>temp media grants")]
    Web --> Vol[("uploads volume")]

    Media -. read-only .-> Vol
    Media --> Redis

    Redis --> Worker["worker<br/>(Node.js / BullMQ)"]
    Worker --> PG
    Worker --> Vol

    Worker --> YT["YouTube Data API v3"]
    Worker --> IG["Instagram Graph API"]
    Worker --> TT["TikTok Content Posting API v2"]
    Worker --> TH["Meta Threads API"]
    Worker --> FB["Facebook Graph / Reels API"]
```

Repository layout (npm workspaces):

- `apps/web` — Next.js 15 App Router UI, session auth, OAuth callbacks, chunked upload endpoint, and post management API.
- `apps/worker` — BullMQ job processor, platform publishing orchestration, token refresh/health sweeps, and safe file cleanup.
- `apps/media` — Isolated read-only HTTP server exposing temporary unguessable `/media/<token>` links and `/robots.txt` for Meta pull-based video ingestion.
- `packages/core` — Shared Prisma schema/client, AES-256-GCM crypto, platform adapters, text adaptation, Reels pre-validation (`moov` faststart + optional `ffprobe`), and quota math.

## Platform Comparison

| Platform | OAuth Flow & Tokens | Upload Method | Limits & Platform Quirks | Validation Status |
|---|---|---|---|---|
| **YouTube** | Google OAuth 2.0 (`youtube.upload`, `youtube.readonly`); refresh token (publish consent screen to avoid 7-day Testing expiry) | Direct resumable chunked upload (8 MB chunks via YouTube Data API v3) | Title ≤ 100 chars, description ≤ 5,000 bytes, 100 uploads/day default bucket (resets midnight PT), explicit visibility (`Public` default in UI) | Validated end-to-end |
| **Instagram Reels** | Meta Unified Login (`config_id` → non-expiring System-User Access Token; health-checked 2×/day) | `video_url` via `apps/media` by default when `MEDIA_PUBLIC_URL` is set (`auto` / `rupload` opt-in; fallback to `rupload` without `MEDIA_PUBLIC_URL`), with `remoteRef` resume | MP4/MOV ≤ 300 MB, 3s–15 min, `moov` faststart pre-check (+ optional `ffprobe`), caption ≤ 2,200 chars, publishes publicly via API | Validated end-to-end |
| **TikTok** | Login Kit v2 Web (`user.info.basic`, `video.publish`, `video.upload`); 24h access token + **atomic** `refresh_token` rotation | Direct chunked `FILE_UPLOAD` (`PUT` with `Content-Range`, 5–64 MB chunks; no tunnel/public URL needed); Direct Post + Inbox/Draft modes | Caption ≤ 2,200 UTF-16 chars, live `creator_info` pre-check, 6 mandatory Direct Post UX guidelines; Production requires **2 separate approvals** (App Review + Direct Post Audit) | Sandbox OAuth, `creator_info`, 6 UX Guidelines & Inbox/Draft validated; Production Direct Post Audit under review |
| **Threads** | Meta Threads OAuth (`threads.net` / `graph.threads.net`, separate `THREADS_APP_ID`/`SECRET`); 60-day token auto-refreshed ≤ 7 days before expiry | Public HTTPS `video_url` via `apps/media` + container polling + `threads_publish` | MP4/MOV ≤ 1 GB, ≤ 5 min, ≤ 500 chars **and** ≤ 500 UTF-8 bytes (word/grapheme-safe truncation), 250 posts/24h | Validated end-to-end |
| **Facebook Page** | Meta Graph API (`META_APP_ID`/`SECRET`, optional `FACEBOOK_CONFIG_ID`); non-expiring Page Access Token, health-checked 2×/day | Reels (3s–90s): binary `rupload` by default (`FACEBOOK_UPLOAD_MODE=rupload`; `auto`/`url` opt-in); Page Videos (> 90s): `graph-video` `file_url` via `apps/media` | Reels 3s–90s (30/24h), Page Videos > 90s, caption ≤ 2,200 chars, optional title ≤ 255 chars | Validated end-to-end |

## Engineering & Security Design

- **Encrypted OAuth tokens at rest:** every access and refresh token is encrypted with **AES-256-GCM** (`v1:<iv>:<tag>:<ciphertext>`) using `TOKEN_ENCRYPTION_KEY`. Losing the key renders stored tokens unreadable rather than exposing plaintext credentials.
- **Hardened single-user authentication:** password stored as a base64-encoded bcrypt hash generated interactively via `npm run hash-password` (avoiding shell/dotenv `$` escaping bugs). Sessions use **HMAC-SHA256** signed `httpOnly` cookies with sliding renewal past half their TTL (`SESSION_TTL_DAYS`, default 90 days) and in-memory brute-force throttling (5 failed attempts per 15 minutes).
- **OAuth integrity & lifecycle:** single-use signed `state` cookies verify every OAuth callback; TikTok refresh tokens rotate **atomically** in PostgreSQL so concurrent requests never reuse an invalidated token; Threads long-lived tokens refresh proactively 7 days before expiry; Instagram and Facebook tokens are health-checked twice daily without silently breaking jobs.
- **Two-hop resumable uploads:** browser uploads stream in 5 MB `Content-Range` chunks (staying below Next.js middleware body buffers); worker uploads stream directly from disk (8 MB YouTube resumable chunks, 5–64 MB TikTok `FILE_UPLOAD` chunks) without loading full video files into memory.
- **Isolated temporary media server (`apps/media`):** mounts `/data/uploads` **read-only**, receives no database URL and no `.env` secrets, and serves videos only via 32-byte URL-safe random Redis tokens with TTL, request caps, and immediate revocation upon container completion or terminal failure. Also serves `/robots.txt` (`Allow: /media/`, `Disallow: /`) for Meta fetchers.
- **Network & filesystem boundaries:** PostgreSQL, Redis, and `worker` stay strictly on the internal Docker network with no host ports published. File cleanup validates canonical paths inside `UPLOAD_DIR` (refusing path traversal) and deletes media only after **every** selected target finishes publishing.

## Quick Start (Local Development)

Requirements: **Docker with Compose** and **Node.js 20+** (for password hashing and running tests).

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies and generate your hashed admin password interactively (writes `ADMIN_PASSWORD_HASH` into `.env`):
   ```bash
   npm install
   npm run hash-password
   ```
3. Generate the two required random secrets and set `POSTGRES_PASSWORD` (keep the password inside `DATABASE_URL` in sync):
   ```bash
   openssl rand -base64 48   # -> SESSION_SECRET
   openssl rand -base64 32   # -> TOKEN_ENCRYPTION_KEY
   ```
4. Add credentials for at least one platform in `.env` (see [docs/manual-steps.md](docs/manual-steps.md)).
5. Start the stack:
   ```bash
   docker compose up --build
   ```
6. Open `http://localhost:3000`, sign in, connect accounts under **Accounts**, and create your first post under **New post**.

Notes:
- Locally, only `web` (`WEB_PORT`, default `3000`) and loopback-only `media` (`127.0.0.1:3100`) bind to the host.
- Prisma migrations run automatically when `web` boots.
- Back up `TOKEN_ENCRYPTION_KEY` safely; without it, stored tokens cannot be decrypted.

## Production Deployment (HTTPS)

### Option A: Standalone VPS with Caddy (`docker-compose.prod.yml`)

1. Point your DNS record (e.g., `fanout.example.com`) to the VPS and open ports `80` and `443`.
2. In `.env`, set `APP_DOMAIN=fanout.example.com`, `APP_URL=https://fanout.example.com`, `MEDIA_PUBLIC_URL=https://fanout.example.com`, and update the platform `*_REDIRECT_URI` values to match.
3. Launch with the production override (adds Caddy automatic HTTPS, sets `SESSION_COOKIE_SECURE=true`, and removes host port mappings from `web` and `media`):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```

### Option B: Behind an Existing Reverse Proxy (`docker-compose.proxy.yml`)

If your VPS already runs Caddy, Traefik, or Nginx on a shared Docker network, set `PROXY_NETWORK` in `.env` (default `proxy`) and run:

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml up -d --build
```

Only `web` (alias `fanout-web`) and `media` (alias `fanout-media`) join the external proxy network; `postgres`, `redis`, and `worker` stay strictly on the internal network. Example Caddyfile block:

```caddyfile
fanout.example.com {
	request_body {
		max_size 0
	}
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

## Optional: AI Text Adaptation

Leave `ANTHROPIC_API_KEY` empty to use free, deterministic templates. Setting `ANTHROPIC_API_KEY` enables optional per-platform rewriting via the Claude API (defaults to `claude-sonnet-5-5`, overridable via `ANTHROPIC_MODEL`). Any AI error automatically falls back to templates, and strict platform length/byte limits are always re-enforced.

## Testing & Validation

Automated tests never call real external APIs — OAuth flows, upload protocols, token rotation, quota math, and media serving are exercised against local fake HTTP servers and in-memory stores.

```bash
npm install
npm run typecheck
npm test --workspaces --if-present
npm run build
```

## Documentation Index

| Document | Purpose |
|---|---|
| [docs/decisions.md](docs/decisions.md) | Architectural Decision Records (ADRs) and engineering rationale |
| [docs/manual-steps.md](docs/manual-steps.md) | Step-by-step setup in Google Cloud, Meta Developers, and TikTok for Developers |
| [docs/platform-approvals.md](docs/platform-approvals.md) | Platform quotas, token lifetimes, API limits, and approval requirements |
| [docs/audit-checklist.md](docs/audit-checklist.md) | YouTube API quota extension / compliance audit checklist |
| [docs/tiktok-audit-checklist.md](docs/tiktok-audit-checklist.md) | TikTok Direct Post UX guidelines, scope justification, and demo script |
| [docs/phase1-run-log.md](docs/phase1-run-log.md) | Phase 1 acceptance run log (Auth + YouTube) |
| [docs/phase2-real-test.md](docs/phase2-real-test.md) | Instagram Reels real-test script and verified findings |
| [docs/phase2-run-log.md](docs/phase2-run-log.md) | Phase 2 acceptance run log (Instagram Reels) |
| [docs/phase3-real-test.md](docs/phase3-real-test.md) | TikTok real-test script, Sandbox findings, and Production approval stages |
| [docs/phase3-run-log.md](docs/phase3-run-log.md) | Phase 3 acceptance run log (TikTok Sandbox & Inbox/Draft) |
| [docs/phase4-real-test.md](docs/phase4-real-test.md) | Threads & Facebook Page real-test script and verified findings |
| [docs/phase4-run-log.md](docs/phase4-run-log.md) | Phase 4 acceptance run log (Threads & Facebook Page) |

## License

MIT — see [LICENSE](LICENSE).
