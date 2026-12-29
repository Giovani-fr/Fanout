# Phase 3: acceptance run

Record of the Phase 3 Sandbox acceptance run: with `docker compose up`, the user connects a TikTok account via Login
Kit (Web) in Sandbox, loads real `creator_info` and the six UX Guideline controls on `New post`, publishes a real video
in **Inbox (Draft)** mode via direct `FILE_UPLOAD` (no tunnel), and sees the target reach `PUBLISHED`
(`SEND_TO_USER_INBOX`) with the draft notice and **Copy TikTok caption** button.

Run date: 2026-12-23, local Docker Compose. Account/creator names, video title, publish IDs and live URLs are omitted
on purpose. No screenshots are included.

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

## Manual run against the real TikTok API (Sandbox)

Done by the owner of the TikTok developer app, from the browser, using a real MP4 video.

1. **Sandbox app setup**: configured **Login Kit** and **Content Posting API** (`user.info.basic`, `video.publish`,
   `video.upload`) with only **`Web`** selected under **Platforms** (enabling `Desktop` requires `localhost`/`127.0.0.1`
   in the Redirect URI), plus the Sandbox metadata required by the portal (1024×1024 app icon, app description, and
   `https://` Terms of Service and Privacy Policy URLs).
2. **TikTok OAuth v2**: opened Fanout through a temporary HTTPS tunnel so the `state` cookie returned on the same host,
   completed **Accounts > Connect TikTok**, approved `user.info.basic`, `video.publish` and `video.upload`, and stored
   the encrypted `access_token` and `refresh_token`.
3. **`creator_info` and 6 UX Guidelines**: on **New post**, `GET /api/tiktok/creator-info` returned the real creator
   nickname, available privacy options and `maxVideoPostDurationSec` from TikTok's API, and all six mandatory UX
   Guideline controls rendered properly.
4. **Inbox (Draft) publish via direct `FILE_UPLOAD` (no tunnel)**: selected **Inbox (Draft)** mode and published a real
   MP4 to a **public** TikTok account. The worker called `/v2/post/publish/inbox/video/init/`, uploaded the video bytes
   directly to TikTok (`FILE_UPLOAD`, independent of `apps/media` and with no public tunnel needed), polled status to
   `SEND_TO_USER_INBOX`, and marked the target `PUBLISHED`. The post page displayed the draft notice and the
   **Copy TikTok caption** button.

## Worker summary

```
[worker] job <id> published
```

## What this run does and does not prove

Proven:

- TikTok OAuth v2 end-to-end in Sandbox using **Login Kit for Web** (`Web` platform only) via a temporary HTTPS tunnel,
  storing encrypted tokens with `user.info.basic`, `video.publish` and `video.upload`.
- Real `GET /api/tiktok/creator-info` integration (live nickname, privacy options and max video duration) and rendering
  of all six mandatory UX Guideline controls on `New post`.
- Direct `FILE_UPLOAD` in **Inbox (Draft)** mode (`/v2/post/publish/inbox/video/init/`, no tunnel required) succeeding
  on a **public** TikTok account, reaching `PUBLISHED` (`SEND_TO_USER_INBOX`) with the draft notice and **Copy TikTok
  caption** button.

Not exercised in this run:

- Direct Post `SELF_ONLY` mode on a private test account.
- Public Direct Post in Production, which requires **two separate approvals** in TikTok for Developers:
  1. **App Review (Production)** — verified **URL properties**, public landing page at `/` plus `/terms` and
     `/privacy`, and a Sandbox demo video.
  2. **Content Posting API — Direct Post Audit** — separate submission via the **`Apply`** button inside
     **Products → Content Posting API** to lift `unaudited_client_can_only_post_to_private_accounts`.
- Real `refresh_token` rotation and `refresh_expires_in` behavior after 24 hours.
- Maximum `FILE_UPLOAD` file size ceiling (1 GB vs 4 GB).
