# Phase 4: real Threads (and Facebook) test

Automated tests run against a local fake HTTP server and an in-memory media grant store. This is the script for real
end-to-end runs and the list of open questions that the official docs did not settle. Fill in the "Result" column as
each item is verified.

## Real test log

- **2026-12-09 (multi-platform publish via `apps/media` `video_url`):**
  - **YouTube, Instagram, and Threads:** published end-to-end on the first attempt using `apps/media` (`video_url`),
    with direct links shown in the panel.
  - **Facebook (Reel via `file_url` on `*.trycloudflare.com`):** failed with
    `HTTP 422: Unable to fetch media from URL, got status code: 403 Restricted by robots.txt.` without the request ever
    reaching `apps/media`.
  - Added `GET` / `HEAD /robots.txt -> 200` (`Allow: /media/`, `Disallow: /`) to `apps/media` (and routed `/robots.txt`
    in `Caddyfile`).
- **2026-12-23 (Facebook Reels via `FACEBOOK_UPLOAD_MODE=rupload` + 4-platform acceptance):**
  - Even with `apps/media` serving `GET /robots.txt -> 200 Allow: /media/`, Facebook `file_url` over
    `*.trycloudflare.com` still failed with `HTTP 422 / 403 Restricted by robots.txt.` without hitting `apps/media`,
    confirming a domain-level block on `trycloudflare.com`.
  - Switching to **`FACEBOOK_UPLOAD_MODE=rupload`** (binary upload straight to `rupload.facebook.com/video-upload/...`,
    no tunnel or `file_url`) published the Facebook Reel on the first attempt, completing the joint 4-platform run
    (**YouTube + Instagram Reels + Threads + Facebook Page**) with all 4 targets in `PUBLISHED`, direct links shown,
    and the `Texts & captions` (copy for manual posting) panel confirmed on the post page.
  - `FACEBOOK_UPLOAD_MODE` default was updated from `auto` to `rupload`. Full anonymized record in
    [phase4-run-log.md](phase4-run-log.md).

## Threads

Do the steps in [manual-steps.md](manual-steps.md) (34-38) first.

### Order

1. **Connect via HTTPS tunnel.** Start a temporary tunnel (`cloudflared tunnel --url http://localhost:3000`), set the
   tunnel callback URL in **Access the Threads API > Settings** and in `THREADS_REDIRECT_URI`, restart `web`, and open
   Fanout through the tunnel URL so the `state` cookie returns on the same host. Go to **Accounts > Connect Threads**,
   approve `threads_basic` and `threads_content_publish`, and confirm `@username` and the 60-day expiry date appear back
   on Accounts.
2. **Start temporary media URL (`apps/media`).** Point a tunnel at `http://localhost:3100` (or use your VPS Caddy URL),
   set `MEDIA_PUBLIC_URL` in `.env`, and restart `worker`. Confirm the worker log shows
   `instagram & threads video_url enabled`.
3. **Publish a short MP4 video (< 30s) with emojis in the text.** Open **New post**, upload a short MP4, generate
   versions, review the **Threads** tab (verify the UTF-8 byte counter up to 500), and publish to Threads only.
   Confirm:
   - container creation succeeds (`remoteRef` saved),
   - polling reaches `FINISHED`,
   - `threads_publish` succeeds and the temporary `/media/<token>` grant is revoked,
   - the returned `permalink` opens the published video post on Threads.
4. **Test retry / timeout resilience (optional).** Publish a slightly larger MP4 (e.g. 20–50 MB) and confirm status
   polling completes cleanly and `apps/media` logs show redacted `/media/<redacted>` requests from Meta's fetcher.
5. **Confirm token refresh (after >= 24h).** Verify that `th_refresh_token` succeeds on a token older than 24 hours
   (manually or when within 7 days of expiry) and extends `expiresAt` by ~60 days.

### Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Does `Authorization: Bearer <token>` work on all `graph.threads.net/v1.0/*` endpoints, or does any endpoint require `access_token` in query/body? [sends `Bearer` header on `/v1.0/*`, query param on `/access_token` and `/refresh_access_token`] | `packages/core/src/adapters/threads.ts` | **Yes (2026-12-09)** — `Bearer` header worked end-to-end for container creation, polling, `threads_publish` and permalink fetch. |
| 2 | Exact format of `error_message` on container `status=ERROR` (e.g. download failure vs unsupported codec) | container polling diagnostics | Not triggered yet (published on 1st attempt). |
| 3 | Typical processing time for a 10–50 MB MP4 video before `status=FINISHED` [polls every 15s up to 20 checks = 5 min] | `pollIntervalMs` / `maxPolls` | **Within default window (2026-12-09)** — real MP4 finished polling cleanly on the 1st attempt via `apps/media` `video_url`. |
| 4 | Is `permalink` immediately populated on `GET /v1.0/{media_id}?fields=permalink` right after `threads_publish`? [best-effort with fallback to `https://www.threads.net/`] | link shown after publishing | **Yes (2026-12-09)** — direct published link displayed in the panel right after `threads_publish`. |
| 5 | Does Threads enforce a strict 500 UTF-8 bytes limit vs 500 Unicode code points when emojis are included? [enforces conservative 500 UTF-8 bytes ceiling] | `adapt.ts` / `post-input.ts` | Not tested right at the 500-byte boundary yet. |
| 6 | Does `GET /refresh_access_token` return the exact same `expires_in` (~5,184,000s / 60 days) and keep the previous token valid or rotate it? [stores new token in both `accessTokenEnc` and `refreshTokenEnc`] | worker automatic refresh | Not exercised yet (token refresh runs after >= 24h / <= 7d before expiry). |

## Facebook

Do the steps in [manual-steps.md](manual-steps.md) (39-43) first.

### Order

1. **Connect via HTTPS tunnel.** Start a temporary tunnel (`cloudflared tunnel --url http://localhost:3000`), register
   `https://<tunnel>/api/oauth/facebook/callback` in the Meta app and in `FACEBOOK_REDIRECT_URI`, restart `web`, and
   open Fanout through the tunnel URL so the `state` cookie returns on the same host. Go to **Accounts > Connect
   Facebook Page**, select your Page(s), and confirm each Page appears with `Login does not expire`.
2. **Reel (default `FACEBOOK_UPLOAD_MODE=rupload`, binary upload).** Upload a Reel MP4 (3s–90s), leave format on
   **Reel (up to 90s)**, and publish to Facebook. Confirm `start` → binary `rupload` → `finish` succeeds without
   needing a tunnel or `file_url`, and the returned `permalink_url` opens the Reel on the Page.
3. **Reel via `file_url` (optional, custom VPS domain only).** Set `FACEBOOK_UPLOAD_MODE=auto` (or `url`) with
   `MEDIA_PUBLIC_URL` pointing to your own VPS domain (Caddy routing `/media/*` and `/robots.txt` — do **not** use
   `*.trycloudflare.com`, which Facebook blocks with `403 Restricted by robots.txt`). Confirm `rupload` accepts the
   `file_url` header, the temporary grant is revoked, and the Reel publishes cleanly.
4. **Page Video (> 90s via `graph-video`).** Upload a video longer than 90s, select **Page Video (over 90s — uses
   `MEDIA_PUBLIC_URL`)**, fill an optional title, and publish. Confirm `POST graph-video/{page_id}/videos` succeeds,
   the temporary grant is revoked after upload completes, and the link opens the video on the Page.
5. **Verify `checkToken`.** Confirm the worker's periodic token check keeps the Page account healthy (no `authError`).

### Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Does a Business-type Meta app accept standard `scope=pages_show_list,pages_read_engagement,pages_manage_posts`, or does it require `FACEBOOK_CONFIG_ID`? [supports both: `config_id` when set, `scope` otherwise] | `getAuthUrl` / `.env` | **Confirmed with `FACEBOOK_CONFIG_ID` (SUAT)** — Facebook Login for Business configuration connected the Page cleanly; plain `scope` without `config_id` was not needed. |
| 2 | Does `connectAll` return Pages on `/me/accounts` or only on `/me/assigned_pages` when using SUAT? [tries `/me/accounts`, falls back to `/me/assigned_pages`] | `connectAll` | **Confirmed (SUAT login)** — Page discovered and saved with a non-expiring Page Access Token (`expiresAt: null`). |
| 3 | Actual caption character ceiling on `video_reels` `description` [conservative 2,200 chars] | `adapt.ts` / `post-input.ts` | Not tested right at the 2,200-char ceiling yet. |
| 4 | Does `rupload` accept `file_url` pointing to a quick Cloudflare tunnel (`apps/media`) for Reels > 15 MB without timeout? | Reel upload strategy | **No (2026-12-09 / 2026-12-23)** — Meta returned `HTTP 422` (`403 Restricted by robots.txt.`) on `*.trycloudflare.com` without ever reaching `apps/media`, even after `apps/media` served `GET /robots.txt -> 200 Allow: /media/`. Binary `rupload` (`FACEBOOK_UPLOAD_MODE=rupload`, now default) published on the 1st attempt; `file_url` on a custom VPS domain remains untested. |
| 5 | Exact `status` structure returned by `GET /{video_id}?fields=status,permalink_url` right after `finish` and after `graph-video/{page_id}/videos` [handles full phase object and simplified status safely] | `publishReel` / `publishPageVideo` | Reel `finish` + status/permalink read succeeded on 2026-12-23; Page Video (`format: "video"`, > 90s) not exercised yet. |
| 6 | Is `permalink_url` relative (`/reel/...`) or absolute, and is it populated immediately after `finish`? [normalizes relative paths against `https://www.facebook.com`, falls back to homepage] | link shown after publishing | **Confirmed (2026-12-23)** — direct Reel link displayed in the panel right after `finish`. |
