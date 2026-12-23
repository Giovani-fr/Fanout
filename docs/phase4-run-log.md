# Phase 4: acceptance run

Record of the Phase 4 "done" criterion: with `docker compose up`, the user connects Threads and a Facebook Page,
creates a single post targeting all four validated platforms (**YouTube**, **Instagram Reels**, **Threads** and
**Facebook Page**) with a real video, publishes it, and sees all four targets reach `PUBLISHED` with direct links and
the copyable `Texts & captions` panel on the post page.

Run dates: 2026-12-09 and 2026-12-23, local Docker Compose. Account/Page names, video title, video/Reel/Thread IDs and
live URLs are omitted on purpose. No screenshots are included.

## Environment

```
$ docker compose ps
fanout-media-1      Up (healthy)   127.0.0.1:3100->3100/tcp  (loopback only)
fanout-postgres-1   Up (healthy)   5432/tcp                  (not published on the host)
fanout-redis-1      Up (healthy)   6379/tcp                  (not published on the host)
fanout-web-1        Up (healthy)   0.0.0.0:3000->3000/tcp
fanout-worker-1     Up (healthy)   3001/tcp                  (internal only)
```

All 5 containers ran healthy on local Docker Compose.

## Manual run against real YouTube, Instagram, Threads and Facebook APIs

Done by the owner of the Meta business portfolio and Google Cloud project, from the browser, using a single real
vertical MP4 video.

1. **Threads and Facebook Page OAuth**:
   - **Threads**: connected via HTTPS tunnel callback (`threads_basic`, `threads_content_publish`), storing a 60-day
     long-lived token encrypted at rest.
   - **Facebook Page**: connected via Facebook Login for Business (`FACEBOOK_CONFIG_ID`, Business Integration System
     User / SUAT), storing the Page Access Token encrypted at rest with no expiration (`expiresAt: null`).
2. **Joint 4-platform publish — initial run (2026-12-09)**: uploaded the video once, reviewed platform fields, and
   published to YouTube, Instagram Reels, Threads and Facebook Page from the same post with `apps/media` exposed through
   a temporary `*.trycloudflare.com` tunnel (`MEDIA_PUBLIC_URL`).
   - **YouTube**: published on the first attempt with the direct video link shown in the panel.
   - **Instagram Reels**: published end-to-end via `apps/media` (`video_url`) with the direct Reel link shown in the
     panel.
   - **Threads**: published on the first attempt via `apps/media` (`video_url`), passed container polling, revoked the
     temporary `/media/<token>` grant, and displayed the published link in the panel.
   - **Facebook Page (Reel via `file_url`)**: failed with
     `HTTP 422: Unable to fetch media from URL, got status code: 403 Restricted by robots.txt.` without the request ever
     reaching `apps/media`.
3. **`robots.txt` test on `apps/media` vs `*.trycloudflare.com`**: added `GET` / `HEAD /robots.txt -> 200`
   (`Allow: /media/`, `Disallow: /`) to `apps/media` (and routed `/robots.txt` in `Caddyfile`). Re-testing Facebook
   `file_url` over `*.trycloudflare.com` still returned `HTTP 422 / 403 Restricted by robots.txt.` without any request
   hitting `apps/media`, confirming that Facebook's fetcher blocks `file_url` on the `trycloudflare.com` quick-tunnel
   domain itself.
4. **Facebook Page (Reel via `FACEBOOK_UPLOAD_MODE=rupload`, 2026-12-23)**: switched Facebook Reels to direct binary
   upload (`FACEBOOK_UPLOAD_MODE=rupload`, sending bytes straight to `rupload.facebook.com/video-upload/...` with no
   tunnel and no `file_url`). Facebook Reels published on the first attempt, bringing all four targets (**YouTube**,
   **Instagram Reels**, **Threads** and **Facebook Page**) to `PUBLISHED` with direct links in the panel. `rupload` was
   then made the default for `FACEBOOK_UPLOAD_MODE`.
5. **Post page UX (`Texts & captions`)**: confirmed the `Texts & captions` (copy for manual posting) panel renders on
   the post page with the adapted, copyable platform texts.

## Worker summary

```
[worker] instagram, threads & facebook video_url enabled (<https-tunnel>, instagram=auto/15MB, facebook=rupload/15MB)
[worker] job <id> published
```

## What this run does and does not prove

Proven:

- Joint 4-platform publishing (**YouTube + Instagram Reels + Threads + Facebook Page**) from a single uploaded video,
  with all 4 targets reaching `PUBLISHED` and direct links displayed in the panel.
- Threads OAuth and end-to-end video publishing on the first attempt via `apps/media` (`video_url`) with `Bearer`
  authentication, status polling, temporary grant revocation and permalink display.
- Facebook Page OAuth via `FACEBOOK_CONFIG_ID` (SUAT) saving a non-expiring Page Access Token (`expiresAt: null`).
- Real behavior of Facebook's `file_url` fetcher on quick Cloudflare tunnels: `*.trycloudflare.com` is rejected with
  `HTTP 422 / 403 Restricted by robots.txt.` before requests reach `apps/media`, even when `apps/media` serves
  `GET /robots.txt -> 200 Allow: /media/`.
- Direct binary `rupload` for Facebook Reels (`FACEBOOK_UPLOAD_MODE=rupload`, now the default) publishes on the first
  attempt without needing a tunnel or `file_url`, and returns the published permalink.
- The `Texts & captions` (copy for manual posting) panel displays copyable adapted texts on the post detail page.

Not exercised in this run:

- Threads automatic 60-day token refresh (`th_refresh_token` after >= 24 hours / within 7 days of expiry).
- Threads strict 500 UTF-8 bytes vs Unicode code points edge case right at the boundary with multi-byte emojis.
- Facebook Page Video mode (`format: "video"`, videos > 90s via `graph-video/{page_id}/videos` + `file_url`).
- Facebook Reels `file_url` mode (`FACEBOOK_UPLOAD_MODE=auto` or `url`) over a custom VPS domain with Caddy.
- Production Compose deployment with Caddy serving `/media/*` and `/robots.txt` on a custom domain.
