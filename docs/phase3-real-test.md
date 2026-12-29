# Phase 3: real TikTok test

Automated tests run against a local fake HTTP server. This is the script for real end-to-end runs and the list of open
questions that the official docs did not settle. Fill in the "Result" column as each item is verified.

## Real test log

- **2026-12-23 (Sandbox — OAuth v2, `creator_info` and `Inbox (Draft)`):**
  - App configured in **Sandbox** with **Login Kit for Web** (`Web` platform **only** — enabling `Desktop` forces
    `localhost`/`127.0.0.1` in the Redirect URI), 1024×1024 app icon, description, and `https://` Terms/Privacy URLs.
  - **OAuth v2** (`user.info.basic`, `video.publish`, `video.upload`) succeeded via a temporary HTTPS tunnel.
  - **`GET /api/tiktok/creator-info`** loaded the real creator nickname, privacy options and `maxVideoPostDurationSec`
    from TikTok's API, and all 6 UX Guideline controls rendered cleanly on **New post**.
  - **`Inbox (Draft)` mode** (`/v2/post/publish/inbox/video/init/` + direct `FILE_UPLOAD` without any tunnel) succeeded
    on a **public** account, reaching `PUBLISHED` (`SEND_TO_USER_INBOX`) with the draft notice and the **Copy TikTok
    caption** button. Full anonymized record in [phase3-run-log.md](phase3-run-log.md).
  - **Still open:** Direct Post `SELF_ONLY` (private account), public Direct Post (awaits the two separate Production
    approvals below), real `refresh_token` rotation after 24h, and maximum `FILE_UPLOAD` size (1 GB vs 4 GB).

## Production release: two separate TikTok portal approvals

Unlocking public **Direct Post** in Production requires completing **two distinct approvals** in TikTok for Developers:

1. **App Review (Production):** requires verified **URL properties** (domain ownership), a publicly accessible landing
   page at `/` plus `/terms` and `/privacy` over HTTPS, and a **Sandbox demo video** showing Login Kit OAuth and the
   posting UI.
2. **Content Posting API — Direct Post Audit:** submitted separately via the **`Apply`** button inside
   **Products → Content Posting API**. Until this audit is approved, Direct Post returns
   `unaudited_client_can_only_post_to_private_accounts` on public accounts even after the main Production App Review
   succeeds.

Do the steps in [manual-steps.md](manual-steps.md) (28-32) first.

## Order

1. **Connect via HTTPS tunnel.** Start a temporary tunnel (`cloudflared tunnel --url http://localhost:3000`), set the
   tunnel callback URL in TikTok for Developers and in `TIKTOK_REDIRECT_URI`, restart `web`, and open Fanout through the
   tunnel URL so the `state` cookie returns on the same host. Go to **Accounts > Connect TikTok**, approve the scopes,
   and confirm the creator name appears back on Accounts.
2. **Check `creator_info` and UX guidelines.** Open **New post**, tick **TikTok**, and verify:
   - nickname, `@username`, avatar and `maxVideoPostDurationSec` load from `/api/tiktok/creator-info`;
   - **Privacy** starts empty (`-- Select privacy --`), **Allow Comment / Duet / Stitch** start unchecked, **Commercial
     content disclosure** starts off, and turning on **Branded content** disables `SELF_ONLY` and updates the consent
     notice dynamically.
3. **Direct Post (`SELF_ONLY`) with a short video (< 5 MB).** Upload a 5 to 10 second MP4 under 5 MB, pick `Only me
   (private)` (`SELF_ONLY`), accept the posting terms, and publish to TikTok only. Confirm status transitions to
   published and the private video appears in the test account.
4. **Inbox (Draft) mode and Copy caption.** Create a second post with TikTok set to **Inbox (Draft)**. Confirm status
   reaches published with the inbox note, click **Copy TikTok caption**, and verify the draft arrives in the TikTok
   mobile app inbox.
5. **Multi-chunk upload (> 15 MB).** Upload a video larger than 15 MB (for example, 25 MB, which splits into 10 MB + 15 MB
   chunks under the default chunk size). Confirm all `PUT` chunks return 206/201, progress updates smoothly, and the
   post completes.

## Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Maximum file size accepted by `FILE_UPLOAD` (1 GB vs 4 GB cited across docs) | large videos | Not tested yet. |
| 2 | Does `/v2/post/publish/inbox/video/init/` work on a public account before audit, or does it also require a private account? | Inbox mode pre-audit | **Yes (2026-12-23)** — Sandbox `Inbox (Draft)` via direct `FILE_UPLOAD` (no tunnel) completed in `PUBLISHED` (`SEND_TO_USER_INBOX`) on a **public** account, showing the draft notice and **Copy TikTok caption** button. |
| 3 | Real `refresh_token` rotation behavior and `refresh_expires_in` value (365d vs 180d) [stores returned `refresh_token` atomically] | `/api/tiktok/creator-info` and worker refresh | Not exercised yet (requires waiting > 24h for token expiry). |
| 4 | Is `publicaly_available_post_id` empty or populated on `SELF_ONLY` Direct Post? [falls back to `publish_id` and generic link when empty] | link shown after publishing | Not exercised yet (`SELF_ONLY` Direct Post on a private account and public Direct Post after audit remain untested). |
| 5 | Typical moderation / processing time before `PUBLISH_COMPLETE` or `SEND_TO_USER_INBOX` [polls every 5s up to 36 checks] | polling timeout | **Confirmed for `SEND_TO_USER_INBOX` (2026-12-23)** — Inbox/Draft completed cleanly within the default polling window; `PUBLISH_COMPLETE` (Direct Post) not exercised yet. |
