# Phase 2: acceptance run

Record of the Phase 2 "done" criterion: with `docker compose up` the user connects an Instagram professional account via
Unified Login, creates a single post targeting both YouTube and Instagram Reels with a real video, publishes it, and sees
the direct published links in the panel.

Run date: 2026-12-03, local Docker Compose. Account names, video title, video/Reel IDs and live URLs are omitted on
purpose. No screenshots are included.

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

## Manual run against real YouTube and Instagram APIs

Done by the owner of the Meta business portfolio and Google Cloud project, from the browser, using a single real
vertical MP4 video (~78.8 MB).

1. **Instagram Unified Login** (completed on 2026-12-02): connected the professional account via HTTPS tunnel callback;
   stored a non-expiring Business Integration System User token (SUAT) with `instagram_basic` and
   `instagram_content_publish`, encrypted at rest.
2. **Joint post creation (YouTube + Instagram Reels)**: uploaded the ~78.8 MB MP4 once, reviewed platform fields, and
   triggered publishing for both targets from the same post.
3. **YouTube**: published on the first attempt and returned the direct YouTube Short link.
4. **Instagram — first attempt via `rupload`**: Graph container creation (`POST /<ig-user>/media` with `Bearer`)
   succeeded and bytes streamed to `rupload.facebook.com` (`Authorization: OAuth`), then failed after a prolonged upload
   with `HTTP 400: Request processing failed` (`ProcessingFailedError`). This confirmed Meta's short synchronous
   processing timeout on `rupload` for larger videos.
5. **Instagram — Plan B enabled (`apps/media` + `video_url`)**: exposed only `apps/media` (`127.0.0.1:3100`) through a
   temporary HTTPS tunnel, set `MEDIA_PUBLIC_URL` with hybrid defaults (`INSTAGRAM_UPLOAD_MODE=auto`,
   `INSTAGRAM_RUPLOAD_MAX_MB=15`), and restarted the worker. On Retry, Fanout created a temporary `/media/<token>` grant
   in Redis and created the container with `video_url`; Meta downloaded the ~78.8 MB video asynchronously through the
   tunnel.
6. **Instagram — `remoteRef` resume and publication**: on the following Retry, the worker queried the saved `remoteRef`
   container, saw `status_code=FINISHED`, skipped re-uploading the 78.8 MB file, called `media_publish` (`job 6
   published`), cleared `authError` on the account, and read the direct permalink `https://www.instagram.com/reels/<id>/`.
   Without sending `share_to_feed`, the Reel appeared in both the main profile grid (feed) and the Reels tab, with no
   duplicate post.

## Worker summary

```
[worker] instagram video_url enabled (<https-tunnel>, mode=auto, ruploadMaxMb=15)
[worker] job 6 published
```

## What this run does and does not prove

Proven:

- Instagram Unified Login end-to-end (SUAT with no expiration, `instagram_basic` + `instagram_content_publish` sufficient
  for container creation, status polling, `media_publish` and `permalink`).
- Single-video multi-platform publishing (YouTube + Instagram Reels from one post).
- Real failure mode of Meta `rupload` on large files (~78.8 MB -> `HTTP 400 ProcessingFailedError`) and recovery via
  hybrid Plan B (`apps/media` on `127.0.0.1:3100` + HTTPS tunnel + `video_url`).
- Container resume via `remoteRef`: Retry detected `FINISHED`, skipped re-uploading the 78.8 MB file, published once,
  cleared `authError`, and saved the direct `/reels/<id>/` permalink.
- Default Reel placement without `share_to_feed` (visible on both the main profile grid and the Reels tab).

Not exercised in this run:

- `#3`: exact error message text returned by Meta for a reused/expired OAuth authorization code,
- `#7`: mid-upload `rupload` byte-offset resume (`offset` + `file_size`) on a small video (<= 15 MB),
- `#10`: Instagram's daily publishing cap (50 vs 100 posts/day),
- small-video (`<= 15 MB`) end-to-end publish over `rupload`,
- production Compose with Caddy routing `/media/*` over a custom domain.
