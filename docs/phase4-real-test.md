# Phase 4: real Threads (and Facebook) test

Automated tests run against a local fake HTTP server and an in-memory media grant store. This is the script for real
end-to-end runs and the list of open questions that the official docs did not settle. Fill in the "Result" column as
each item is verified.

## Real test log

- **2026-12-09 (multi-platform publish via `apps/media` `video_url`):**
  - **YouTube, Instagram, and Threads:** published end-to-end successfully using `apps/media` (`video_url`).
  - **Facebook:** failed with `HTTP 422: Unable to fetch media from URL, got status code: 403 Restricted by robots.txt.`
    because Facebook's media crawler requests `/robots.txt` before downloading `/media/<token>`.
  - **Fix applied:** added `GET` / `HEAD /robots.txt` to `apps/media` (and routed `/robots.txt` in `Caddyfile`) serving
    `Allow: /media/` and `Disallow: /`. Next step: re-run Facebook publish to confirm `file_url` succeeds.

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
| 1 | Does `Authorization: Bearer <token>` work on all `graph.threads.net/v1.0/*` endpoints, or does any endpoint require `access_token` in query/body? [sends `Bearer` header on `/v1.0/*`, query param on `/access_token` and `/refresh_access_token`] | `packages/core/src/adapters/threads.ts` | |
| 2 | Exact format of `error_message` on container `status=ERROR` (e.g. download failure vs unsupported codec) | container polling diagnostics | |
| 3 | Typical processing time for a 10–50 MB MP4 video before `status=FINISHED` [polls every 15s up to 20 checks = 5 min] | `pollIntervalMs` / `maxPolls` | |
| 4 | Is `permalink` immediately populated on `GET /v1.0/{media_id}?fields=permalink` right after `threads_publish`? [best-effort with fallback to `https://www.threads.net/`] | link shown after publishing | |
| 5 | Does Threads enforce a strict 500 UTF-8 bytes limit vs 500 Unicode code points when emojis are included? [enforces conservative 500 UTF-8 bytes ceiling] | `adapt.ts` / `post-input.ts` | |
| 6 | Does `GET /refresh_access_token` return the exact same `expires_in` (~5,184,000s / 60 days) and keep the previous token valid or rotate it? [stores new token in both `accessTokenEnc` and `refreshTokenEnc`] | worker automatic refresh | |

## Facebook

Do the steps in [manual-steps.md](manual-steps.md) (39-43) first.

### Order

1. **Connect via HTTPS tunnel.** Start a temporary tunnel (`cloudflared tunnel --url http://localhost:3000`), register
   `https://<tunnel>/api/oauth/facebook/callback` in the Meta app and in `FACEBOOK_REDIRECT_URI`, restart `web`, and
   open Fanout through the tunnel URL so the `state` cookie returns on the same host. Go to **Accounts > Connect
   Facebook Page**, select your Page(s), and confirm each Page appears with `Login does not expire`.
2. **Reel (short video < 15 MB, binary `rupload`).** Upload a 5–15 second MP4 (< 15 MB), leave format on **Reel (up to
   90s)**, and publish to Facebook only. Confirm `start` → binary `rupload` → `finish` succeeds and the returned
   `permalink_url` opens the Reel on the Page.
3. **Reel (larger video > 15 MB, `file_url` via `apps/media`).** Ensure `MEDIA_PUBLIC_URL` is configured and `worker`
   logs `instagram, threads & facebook video_url enabled`. Upload a > 15 MB Reel (<= 90s) and confirm `rupload`
   accepts the `file_url` header, the temporary grant is revoked, and the Reel publishes cleanly.
4. **Page Video (> 90s via `graph-video`).** Upload a video longer than 90s, select **Page Video (over 90s — uses
   `MEDIA_PUBLIC_URL`)**, fill an optional title, and publish. Confirm `POST graph-video/{page_id}/videos` succeeds,
   the temporary grant is revoked after upload completes, and the link opens the video on the Page.
5. **Verify `checkToken`.** Confirm the worker's periodic token check keeps the Page account healthy (no `authError`).

### Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Does a Business-type Meta app accept standard `scope=pages_show_list,pages_read_engagement,pages_manage_posts`, or does it require `FACEBOOK_CONFIG_ID`? [supports both: `config_id` when set, `scope` otherwise] | `getAuthUrl` / `.env` | |
| 2 | Does `connectAll` return Pages on `/me/accounts` or only on `/me/assigned_pages` when using SUAT? [tries `/me/accounts`, falls back to `/me/assigned_pages`] | `connectAll` | |
| 3 | Actual caption character ceiling on `video_reels` `description` [conservative 2,200 chars] | `adapt.ts` / `post-input.ts` | |
| 4 | Does `rupload` accept `file_url` pointing to a quick Cloudflare tunnel (`apps/media`) for Reels > 15 MB without timeout? | hybrid Reel upload | |
| 5 | Exact `status` structure returned by `GET /{video_id}?fields=status,permalink_url` right after `finish` and after `graph-video/{page_id}/videos` [handles full phase object and simplified status safely] | `publishReel` / `publishPageVideo` | |
| 6 | Is `permalink_url` relative (`/reel/...`) or absolute, and is it populated immediately after `finish`? [normalizes relative paths against `https://www.facebook.com`, falls back to homepage] | link shown after publishing | |
