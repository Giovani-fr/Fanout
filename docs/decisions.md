# Decisions

Short records of why Fanout is built the way it is.

## Monorepo with npm workspaces
`apps/web`, `apps/worker` and `packages/core`. The web app and the worker share types, adapters, crypto and the
Prisma client through `core`, without publishing a package. Client components import only `@fanout/core/adapt`
so server-only code (Prisma, BullMQ) never reaches the browser bundle.

## Separate worker with BullMQ and Redis
Uploads to a platform can take minutes and must survive restarts, retries and scheduling. A queue gives delayed jobs
(scheduling), exponential backoff and a clear boundary: the web app only enqueues, the worker publishes.

## One adapter per platform
Each platform implements `connect`, `publish` and `status`. Instagram and TikTok are empty stubs in Phase 1 so
adding them later does not touch the queue, the UI or the database model.

## Single-user login
The app is personal. One bcrypt hash in `.env` (base64-encoded so `$` never breaks Docker or dotenv, generated via an
interactive `npm run hash-password` prompt so shell quoting never mangles special characters), a signed `httpOnly`
cookie (configurable via `SESSION_TTL_DAYS`, default 90 days, with sliding renewal once past half its lifetime), and an
in-memory limit of 5 failures per 15 minutes. No user table, no registration.

## Token encryption
OAuth tokens are encrypted with AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`) using `TOKEN_ENCRYPTION_KEY`. The version
prefix allows changing the format later. Losing the key means reconnecting accounts.

## Resumable chunked uploads, in two hops
Browser to server: 5 MB chunks with `Content-Range`, resumable through a status request. 5 MB stays below the
10 MB body buffer of the Next.js middleware. Server to YouTube: the official resumable protocol with 8 MB chunks
(a multiple of 256 KB), resume by querying the received range, exponential backoff on 5xx and network errors.
Nothing loads the whole file into memory.

## Visibility is always explicit, default private
Since 2026-11-02 unverified projects are no longer forced to private, and an omitted `privacyStatus` defaults to
public. Fanout always sends it, defaulting to `private`, changeable per post.

## Quota errors wait instead of failing
A quota error is scheduled after the next reset (midnight Pacific Time, DST-aware) with `moveToDelayed`, without
spending a retry attempt. A hard ceiling of 10 total attempts prevents infinite loops.

## Atomic claim
A target moves to `UPLOADING` with a conditional update. Two workers (or a duplicated job) cannot upload the same
video twice. A stale `UPLOADING` state older than 15 minutes can be claimed again.

## Text adaptation: templates first, AI optional
Templates are free and deterministic and always work. The Claude API is opt-in (`ANTHROPIC_API_KEY`), uses
structured output, and any failure falls back to templates. Platform limits are re-applied to AI output. No
server-side model fallback: the app-level fallback to templates is enough and keeps behavior predictable.

## Safe cleanup
Videos are deleted only when every selected platform has published, so failed targets can be retried. Deletion is
restricted to `UPLOAD_DIR`; paths outside it are refused. An hourly sweep handles the "after N days" policy and
abandoned uploads.

## Tests never touch the real platforms
The publish logic runs against a simulated adapter and an in-memory store. The YouTube upload protocol runs against
a local fake HTTP server. Real publishing is a manual check, never an automated test.

## Instagram: Unified Login, not Instagram Login
The first plan used "Instagram API with Instagram Login" (no Page, `instagram_business_*`). The real Meta panel of a new
app offers only Unified Login (needs a business portfolio) and the obsolete Facebook Login, so Phase 2 was rewritten
around Unified Login: a configuration gives a `config_id`, the login URL carries it with no `scope`, and the code is
exchanged on `graph.facebook.com` with the Meta app ID and secret. One login can share several Instagram accounts, and
all of them are saved with the same token.

## Instagram: hybrid upload (rupload for small files, apps/media video_url for larger ones)
The initial Phase 2 design sent every Reel straight to `rupload.facebook.com` to avoid needing a public link. In the
first real upload test (2026-12-03), a 78.8 MB MP4 created the container and streamed to `rupload`, then failed with
`HTTP 400: Request processing failed` (`ProcessingFailedError`), confirming Meta's short synchronous timeout on
`rupload`.

Fanout now uses a hybrid strategy (`INSTAGRAM_UPLOAD_MODE=auto` by default):
- Videos up to `INSTAGRAM_RUPLOAD_MAX_MB` (default `15` MB) — or all videos when `MEDIA_PUBLIC_URL` is not configured —
  use `rupload` (`content-type: application/octet-stream`). The token only goes to the configured `rupload` host. A
  non-retriable `rupload` failure clears `remoteRef` so a manual Retry creates a fresh container instead of reusing the
  dead one.
- Larger videos (when `MEDIA_PUBLIC_URL` is set to a valid `https://` URL, or whenever `INSTAGRAM_UPLOAD_MODE=url`)
  create a temporary unguessable `/media/<token>` grant in Redis served by `apps/media` and create the container with
  `video_url` so Meta downloads the file asynchronously. The token is revoked on `FINISHED`, terminal `ERROR`/`EXPIRED`,
  or container creation failure, and left active during retryable `processing_timeout` polls. On retry, an `IN_PROGRESS`
  container without `uploading_phase.bytes_transferred` goes straight back to polling instead of calling `rupload`.

## Instagram: check the login, do not renew it
The system user token has no documented refresh call and by default does not expire. What can happen is that it stops
working. The worker checks it twice a day with a cheap call and flags the account (`authError`) when Meta rejects it;
the accounts screen and the home screen then ask to reconnect. A null `expiresAt` means "does not expire". If Meta is
unreachable nothing is changed.

## Instagram: resume with a saved container
The container ID is saved on the target (`remoteRef`) right after it is created. A retry asks Meta where that container
stands: finished, so publish; processing, so wait; interrupted upload, so continue from the bytes received; expired or
failed, so start a new one; already published, so stop and tell the user (never post twice). If the connection drops
during `media_publish` the result is "unconfirmed" and is not retried blindly.

## Reels are validated before upload
Size, extension and the position of `moov` are always checked (no extra software). Codecs, frame rate, resolution,
duration and audio need `ffprobe`, which is optional (`VIDEO_PROBE=ffprobe`) and off by default because the Docker images
do not include it. A missing `ffprobe` is a warning, never an error. The check runs when the post is saved (so the reason
shows on the screen) and again before the first request to Instagram.

## TikTok (Phase 3): audit-ready Direct Post plus Inbox fallback
The goal for TikTok is Direct Post without having to open the mobile app for every video. Because public Direct Post
requires passing TikTok's official audit, Phase 3 will implement all six mandatory UX guidelines from day one (see
[tiktok-audit-checklist.md](tiktok-audit-checklist.md)) and also support Inbox/Draft (`video.upload`) as an option or
fallback. Before audit approval, Direct Post is tested in `SELF_ONLY` mode on a private test account (or via Inbox).

## TikTok (Phase 3): chunked FILE_UPLOAD, not PULL_FROM_URL
Videos will be uploaded directly in chunks (`PUT` to `upload_url` with `Content-Range`, 5 MB to 64 MB per chunk, last
chunk up to 128 MB). That avoids domain verification, removes any need for a public video URL, and keeps TikTok
independent from `apps/media`.

## TikTok (Phase 3): atomic refresh token rotation
TikTok's `access_token` expires every 24 hours and each refresh rotates the `refresh_token`, invalidating the previous
one immediately. Every refresh will persist the new encrypted `refresh_token` and `refresh_expires_in` immediately so a
subsequent job or worker never retries with an invalidated token.

## Phase 4 (Threads + Facebook Page): reuse apps/media and Meta app credentials
- **Shared temporary media server (`apps/media`):** Threads only accepts video publishing through a public HTTPS
  `video_url`, and Facebook Page Videos (> 90s) require `file_url`. Reusing the existing Redis-backed
  `createMediaUrlProvider` keeps one isolated loopback service (`apps/media`) for Instagram, Threads and Facebook
  without exposing the web UI or database. `apps/media` also serves `GET`/`HEAD /robots.txt` (`Allow: /media/`,
  `Disallow: /`, routed by Caddy) for fetchers that check robots rules on custom domains.
- **Threads OAuth & automatic refresh:** Threads lives under its own use case (*Access the Threads API*) with separate
  `THREADS_APP_ID` / `THREADS_APP_SECRET` and 60-day long-lived tokens refreshed via `th_refresh_token` (using the
  long-lived token itself). The worker proactively refreshes Threads tokens whenever <= 7 days remain before expiry
  (`refreshBeforeExpiryMs`), so an active account never lets its token lapse.
- **Facebook Page dual mode (Reel binary `rupload` default vs Page Video):** Reels cover short vertical videos (3s to
  90s, default mode) via `video_reels`. In real runs (2026-12-09 / 2026-12-23), Facebook's `file_url` fetcher rejected
  quick Cloudflare tunnel URLs (`*.trycloudflare.com`) with `HTTP 422 / 403 Restricted by robots.txt.` before ever
  reaching `apps/media`, whereas direct binary `rupload` (`rupload.facebook.com/video-upload/...`) published on the
  first attempt with no tunnel needed. `FACEBOOK_UPLOAD_MODE` therefore defaults to **`rupload`**; `auto` and `url`
  remain available as opt-in modes for custom VPS domains. Longer Page Videos (> 90s, `format: "video"`) continue to
  use `graph-video/{page_id}/videos` with `file_url` via `MEDIA_PUBLIC_URL`. Each shared Page stores its own
  non-expiring Page Access Token (`expiresAt: null`), checked twice a day by the worker alongside Instagram tokens.

## Docker
Postgres and Redis are not published on the host. Locally, `web` publishes `WEB_PORT` and `media` binds only to
loopback (`127.0.0.1:${MEDIA_PORT:-3100}`) so an optional tunnel (`cloudflared tunnel --url http://localhost:3100`)
can expose temporary `/media/<token>` downloads without exposing the admin UI or the LAN. The production override adds
Caddy for automatic HTTPS, removes both host port mappings, and routes `/media/*` to `media:3100`.

## Known limits
- The quota counter in the panel is an estimate: it counts only uploads made through Fanout.
- Rate limiting of login attempts is in memory and resets when the web container restarts.
- The Instagram caption limit (2200) and hashtag limit (30) in `packages/core/src/adapt.ts` come from the old plan and were
  not re-read in the Phase 2 docs. TikTok's 2200-character caption limit (`post_info.title`, UTF-16) is confirmed in the
  official docs; the 10-hashtag cap and 150-character `softCaption` in `packages/core/src/adapt.ts` are Fanout editorial
  conventions because the TikTok API docs do not state a hashtag limit.
- Full Instagram end-to-end Reel publishing via `video_url` still needs a real run after the `rupload` timeout finding.
  See [phase2-real-test.md](phase2-real-test.md).
- The Instagram daily post limit is not checked by Fanout (the docs say 50 and 100 in different places).
- Without `MEDIA_PUBLIC_URL`, Instagram uploads fall back to `rupload`, which is reliable only for small files (~15 MB)
  due to Meta's synchronous processing timeout.
