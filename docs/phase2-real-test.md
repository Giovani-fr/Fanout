# Phase 2: real Instagram test

Every automated test runs against a local fake. This is the script for the first real run, and the list of things the
docs did not settle. Step 1 (Unified Login) succeeded on 2026-12-02; on 2026-12-03 a real 78.8 MB upload confirmed
Meta's synchronous `rupload` failure on larger files, hybrid mode with Plan B (`apps/media` + `video_url`) was enabled,
and end-to-end Reel publishing (including `remoteRef` resume) succeeded (see [phase2-run-log.md](phase2-run-log.md)).
Only `#3`, `#7` and `#10` remain open.

Do the steps in [manual-steps.md](manual-steps.md) (18-26) first.

## Order

1. **Connect.** (Done on 2026-12-02) Accounts > Connect Instagram. Expect: the Meta login (Instagram or Facebook), the
   choice of portfolio and account, then back on Accounts with `@your_account` and "Login does not expire".
2. **Shortest post.** A 5 to 10 second, vertical MP4 (H.264 + AAC, "fast start"), about 5 MB. New post, only Instagram.
3. **Grow.** 30 MB, then 100 MB, then close to 300 MB. Write down at which size anything breaks, and where
   (our request, a proxy, Instagram). The upload is one request, so a limit may show up as a timeout.
4. **Failure checks.** A file with the index at the end (expect Fanout to refuse it on the screen), and a WebM.
5. **Retry.** Stop the worker in the middle of an upload (`docker compose stop worker`), start it again, press Retry.
   Expect it to continue from the bytes already sent, not start over.

## Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Does `state` come back on the redirect when the login URL has `config_id`? [yes] | login: "Invalid login state" means no | Yes — returned intact and validated (2026-12-02). |
| 2 | Is `redirect_uri` accepted in the code exchange? [yes, identical to the login URL] | connect fails with an OAuth error if not | Yes — accepted identical to the login URL (2026-12-02). |
| 3 | Error text of a used or expired code. The code looks for "authorization code has been used / has expired" or "verification code" [guess] | only changes the message shown | |
| 4 | Can `permalink` be read with this token? [maybe; if not, the post still counts as published with a generic link] | link shown after publishing | Yes — returned the direct link `https://www.instagram.com/reels/<id>/` (2026-12-03). |
| 5 | Does `http://localhost` work as the redirect URL? | manual step 24 | No — Meta panel refused both `http://localhost` and `https://localhost`; worked over HTTPS via a temporary tunnel (`trycloudflare.com`) (2026-12-02). |
| 6 | Token expiry offered by the configuration, and the permissions it really grants | connect, publish | SUAT with "Never" expiration (`expires_in` absent; Fanout showed "Login does not expire."). Confirmed end-to-end (2026-12-03): `instagram_basic` + `instagram_content_publish` were sufficient to create the container, poll status, call `media_publish` and read `permalink`. |
| 7 | On resume: `offset` = bytes received and `file_size` = the whole file? [assumed] | retry of an interrupted small-file `rupload` | |
| 8 | Can one request carry up to 300 MB? [assumed: the docs show only this] | step 3 above | No — a 78.8 MB MP4 created the container on Graph and streamed to `rupload`, then failed after a prolonged upload with `HTTP 400: Request processing failed` (`ProcessingFailedError`), confirming Meta's synchronous `rupload` timeout on larger files. Plan B (`apps/media` + `video_url`) is now active in hybrid mode (2026-12-03). |
| 9 | Header scheme: docs mix `Bearer` and `OAuth`. Fanout uses `Bearer` on graph and `OAuth` on rupload | any 400/401 on those calls | `Bearer` on `graph.facebook.com` v27.0 confirmed at login (`/me/assigned_instagram_accounts`) and container creation (`POST /<ig-user>/media`); `OAuth` on `rupload` was accepted by auth (the 78.8 MB test returned `400 ProcessingFailedError`, not `401`) (2026-12-03). |
| 10 | Daily limit: the docs say 100 in one place and 50 in another. Fanout does not check it, so Meta's answer is what you see | many posts in a day | |
| 11 | Does a published Reel need `share_to_feed` or other options? Not sent | how it appears on the profile | No — without sending `share_to_feed`, the published Reel appeared in both the main profile grid (feed) and the Reels tab (2026-12-03). |

## Verified `remoteRef` resume (2026-12-03)

End-to-end container resume was also proven during the 78.8 MB `video_url` run: on Retry, the worker queried the saved
`remoteRef` container, observed `status_code=FINISHED`, skipped re-uploading the 78.8 MB video, called `media_publish`,
read the `permalink`, and completed without creating a duplicate post.

Real finding (2026-12-04): on containers created with `video_url`, Meta rejects `video_status` with HTTP 400
(`code 100, subcode 2207065` — `video_status` is valid only for `upload_type=resumable`). Polling in
`waitUntilFinished` now requests only `id,status,status_code`, and `remoteRef` resume falls back automatically when
Meta returns `subcode 2207065`.

## Plan B (active in hybrid mode)

`apps/media` is now wired in **hybrid mode** (`INSTAGRAM_UPLOAD_MODE=auto`, default):
- Videos up to `INSTAGRAM_RUPLOAD_MAX_MB` (default `15` MB) — or any video when `MEDIA_PUBLIC_URL` is unset — go
  directly through `rupload`.
- Videos larger than `INSTAGRAM_RUPLOAD_MAX_MB` (or all videos when `INSTAGRAM_UPLOAD_MODE=url`) create a temporary
  `/media/<token>` grant in Redis and pass `video_url` to `POST /<ig-user>/media`, letting Meta download the file
  asynchronously. The token is revoked as soon as the container reaches `FINISHED` or fails terminally (`ERROR` /
  `EXPIRED`), and kept alive across retryable `processing_timeout` polls.
- Locally, `media` binds only to `127.0.0.1:${MEDIA_PORT:-3100}` so `cloudflared tunnel --url http://localhost:3100`
  exposes only temporary video tokens (never `web:3000`). On a VPS, Caddy routes `/media/*` to `media:3100`.

Earlier verification (2026-12-02): `apps/media` container build, health check (`Up (healthy)`), and the `CONSUME_LUA`
script in `redisGrantStore` against the real Redis container (`fanout-redis-1`) passed cap enforcement (2 hits allowed,
3rd returns `null`), `revoke`, and TTL expiration with 0 leftover keys.
