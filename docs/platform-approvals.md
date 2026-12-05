# Platform approvals and quotas

Checked against the official docs on 2026-11-27. These rules change often: re-read the linked pages before relying on them.

## YouTube

Sources: [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert),
[quota costs](https://developers.google.com/youtube/v3/determine_quota_cost),
[revision history](https://developers.google.com/youtube/v3/revision_history).

- **Upload cost:** `videos.insert` costs **1 unit** and has its **own bucket: 100 calls per day** by default.
  All other endpoints share a separate 10,000 units/day bucket. Quotas reset at midnight Pacific Time.
- **Visibility:** since 2026-11-02, videos uploaded from *unverified* API projects are **no longer forced to private**.
  If `privacyStatus` is omitted YouTube defaults to **public**, so Fanout always sends it explicitly
  (default `private`, configurable with `YOUTUBE_DEFAULT_PRIVACY`). Some uploads can still default to private
  depending on the creator account settings.
- **No audit is needed to publish.** A compliance audit / quota extension is only needed to **raise the daily limit**
  (for example, publishing more than 100 videos per day). Request it with the
  "YouTube API Services - Audit and Quota Extension Form".
- **Refresh token lifetime:** while the OAuth consent screen is in **Testing**, Google expires refresh tokens after
  **7 days**, and you must reconnect the account weekly. Fix: Google Cloud Console > Google Auth Platform >
  Audience > **Publish app** ("In production"). For a personal, single-user instance you can stay unverified:
  Google shows an "unverified app" warning on the consent screen that you accept once, and tokens stop expiring
  after 7 days. Verification limits for unverified apps were not checked on the pages read: confirm them in the
  Google Identity docs if you plan to use more than your own account.
- **Newer upload fields:** `status.containsSyntheticMedia` and `status.selfDeclaredMadeForKids` exist in `videos.insert`.
  Fanout sends `selfDeclaredMadeForKids: false` by default.

## Instagram

Checked against the official docs on 2026-11-27 (Instagram Platform: overview, Unified Login, content publishing,
resumable uploads, app review, changelog). The pages disagree with each other in places: see the list at the end.

- **Setup used: Instagram API with Unified Login.** Recommended by Meta for new integrations ("new features are
  released only for this setup"). The user logs in with Instagram or Facebook, and **no Facebook Page is needed**.
  The **app must be owned by a business portfolio** (the setup tab does not appear otherwise), and the Instagram account
  must be Business or Creator. The older "Instagram API with Instagram Login" (`instagram_business_*`, `graph.instagram.com`)
  is not announced as retired, but it was not offered in the panel of a new app, and the docs do not say where to
  enable it. The resumable upload is documented only for the Facebook-based setups (Unified and Facebook Login).
- **Token:** a Business Integration System User token. It comes from the code exchange on `graph.facebook.com`, belongs
  to the client's portfolio, and its expiry is chosen in the configuration (the Facebook Login for Business page says it
  defaults to never expiring; a 60-day option exists). No renewal call is documented for it, so Fanout only checks that it
  still works and asks you to reconnect when it does not (removed from the portfolio, account moved, revoked).
- **Permissions:** `instagram_basic` and `instagram_content_publish` (Instagram Login uses `instagram_business_*`).
  The pages also spell the publish permission `instagram_content_publishing` in one place.
- **App Review:** not required to publish to an account you own or manage, while the app is in development mode and
  you have a role on it (Standard Access). Advanced Access, App Review and Live mode are for other people's accounts.
  Business Verification is required before the app can be published (create-app page).
- **Reels specification** (all enforced before upload, see `video-check.ts`): MOV or MP4, no edit lists, `moov` at the
  front; H.264 or HEVC, progressive, closed GOP, 4:2:0; AAC up to 48 kHz, mono or stereo; 23 to 60 fps; width up to 1920;
  aspect 0.01:1 to 10:1 (9:16 recommended); video up to 25 Mbps; 3 seconds to 15 minutes; **300 MB**. Edit lists and
  closed GOP cannot be read reliably and are not checked.
- **Resumable upload:** create the container with `upload_type=resumable`, send the bytes to
  `rupload.facebook.com/ig-api-upload/<version>/<container>` with `Authorization: OAuth`, `offset` and `file_size`,
  check `status_code` (once a minute, for at most 5 minutes), then `media_publish`. This removes the need for a public
  video URL. The pages show a single whole-file request and document no chunk size or per-request limit.
- **Limits:** 400 containers and 100 API-published posts per rolling 24 hours (the carousel section says 50, so treat
  50 as the safe number). Containers expire after 24 hours.
- **Redirect URL:** the Unified Login page asks for an HTTPS address you control. Whether `http://localhost` is accepted
  is unconfirmed (manual step 24).

Where the docs contradict each other (confirm in the real test, see [phase2-real-test.md](phase2-real-test.md)): `Bearer`
vs `OAuth` headers, API version in examples (v19.0 to v27.0), `instagram_content_publish` vs `_publishing`, 50 vs 100
posts per day, and whether `permalink` is readable with this login.

## TikTok

Checked against the official TikTok for Developers docs (`developers.tiktok.com`) on 2026-12-02 (Content Posting API
v2, Login Kit v2, Sandbox, Direct Post UX Guidelines). Re-read before implementing or submitting for audit.

- **Two posting modes (Content Posting API v2):**
  - **Direct Post** (`POST /v2/post/publish/video/init/`, scope `video.publish`): publishes directly to the creator's
    profile with a caption (`post_info.title`, up to 2,200 UTF-16 characters) and `privacy_level`. **Unaudited apps**
    are restricted to `privacy_level: SELF_ONLY` (`403 unaudited_client_can_only_post_to_private_accounts`), require a
    private account for testing, and are capped at 5 unique users per 24 hours. To post publicly, **TikTok's official
    audit is required** (public website with Terms of Service and Privacy Policy, demo video, and compliance with the
    Direct Post UX Guidelines — see [tiktok-audit-checklist.md](tiktok-audit-checklist.md)).
  - **Inbox / Draft** (`POST /v2/post/publish/inbox/video/init/`, scope `video.upload`): sends the video to the
    creator's inbox/drafts in the TikTok mobile app so they can finish posting on their phone. Does not accept a caption
    or privacy level through the API. Capped at **5 pending shares per 24 hours** (`spam_risk_too_many_pending_share`).
- **Upload (`FILE_UPLOAD`):** direct chunked upload via `PUT` to the returned `upload_url` with `Content-Range` (avoids
  `PULL_FROM_URL` and domain verification). Chunk rules: 5 MB to 64 MB per chunk; files under 5 MB are sent as a single
  chunk (`chunk_size = video_size`); the final chunk absorbs the trailing bytes up to 128 MB, so
  `total_chunk_count = Math.floor(video_size / chunk_size)`; 1 to 1,000 chunks total; accepted MIME types are
  `video/mp4`, `video/quicktime` and `video/webm`.
- **Status polling:** `POST /v2/post/publish/status/fetch/` (rate limit: 30 requests/minute per token). States:
  `PROCESSING_UPLOAD`, `PROCESSING_DOWNLOAD`, `SEND_TO_USER_INBOX`, `PUBLISH_COMPLETE` and `FAILED` (with `fail_reason`).
  Note the official API spelling of the public post ID field: `publicaly_available_post_id`.
- **OAuth v2 (Login Kit):** authorization at `https://www.tiktok.com/v2/auth/authorize/` (uses `client_key`, not
  `client_id`), token exchange and refresh at `POST https://open.tiktokapis.com/v2/oauth/token/`, revocation at
  `POST https://open.tiktokapis.com/v2/oauth/revoke/`, and profile lookup at `GET https://open.tiktokapis.com/v2/user/info/`
  (`user.info.basic`). `access_token` expires in 24 hours; `refresh_token` expires in 365 days (some notes mention 180
  days — always store the `refresh_expires_in` returned by the API) and uses **mandatory rotation** (each refresh
  invalidates the previous refresh token and returns a new one).
- **Redirect URI and Sandbox:** *Login Kit for Web* requires an absolute `https://` redirect URI and does not accept
  `http://localhost` (locally, use a temporary HTTPS tunnel only during the login flow). *Login Kit for Desktop* accepts
  `http://127.0.0.1:*/callback/` or `http://localhost:<port>/callback/` with PKCE. The developer portal allows up to 5
  sandboxes and 10 target test accounts, but Sandbox does not support public posting.

Not stated or conflicting in the docs (to be confirmed in the real test):
- Maximum file size for `FILE_UPLOAD`: chunking docs mention up to 4 GB, while other sources mention 1 GB (to be
  confirmed in the real test).
- Hashtag limit: not stated in the API docs (hashtags count inside the 2,200 UTF-16 character limit of `post_info.title`).
- Daily post ceiling per account: sources cite ~15/day and ~25/day (not stated as a guaranteed fixed number; handle
  `429` / `rate_limit_exceeded` and `spam_risk_too_many_posts`).
- Whether `/v2/post/publish/inbox/video/init/` on an unaudited or Sandbox app works with a public account or also
  requires a private account (to be confirmed in the real test).

## Threads

Checked against the official Meta Threads API docs (`developers.facebook.com`) on 2026-12-05 (OAuth, long-lived tokens,
video publishing, container status, rate limits). Re-read before submitting for App Review.

- **Separate OAuth & credentials (`threads.net` / `graph.threads.net`):** Threads uses its own App ID and App Secret
  under the *Access the Threads API* use case in the Meta App Dashboard (`THREADS_APP_ID` / `THREADS_APP_SECRET`,
  distinct from `META_APP_ID` / `META_APP_SECRET`). Authorization happens at `https://threads.net/oauth/authorize`
  with scopes `threads_basic,threads_content_publish`.
- **Tokens (short → long → refresh):**
  - `POST https://graph.threads.net/oauth/access_token` exchanges the authorization code for a **short-lived token**
    (valid for 1 hour).
  - `GET https://graph.threads.net/access_token?grant_type=th_exchange_token` immediately exchanges it for a
    **long-lived token** (valid for **60 days**).
  - `GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token` renews an unexpired long-lived
    token (must be at least 24 hours old) for another 60 days using the long-lived token itself. Fanout refreshes it
    automatically when publishing within 7 days of expiry. If it expires before being renewed, the user must reconnect.
- **Video publishing (public `video_url` only):** Threads does not document a resumable binary upload endpoint like
  Instagram `rupload`; videos are passed via a public HTTPS `video_url` (reusing Fanout's `apps/media` service and
  `MEDIA_PUBLIC_URL`):
  1. `POST /v1.0/{user_id}/threads` with `media_type=VIDEO`, `video_url` and `text` → returns a container `id`.
  2. Poll `GET /v1.0/{container_id}?fields=status,error_message` until `FINISHED` (states: `IN_PROGRESS`, `FINISHED`,
     `PUBLISHED`, `ERROR`, `EXPIRED`).
  3. `POST /v1.0/{user_id}/threads_publish` with `creation_id` → returns the published `media_id`.
  4. `GET /v1.0/{media_id}?fields=permalink` fetches the public post link (best effort).
- **Documented limits:** MP4 or MOV up to **1 GB** and **300 seconds (5 minutes)**; text up to **500 characters**
  (emojis count in UTF-8, so Fanout enforces a conservative 500-byte UTF-8 ceiling); **250 posts per 24 hours** per
  profile.
- **Development mode & App Review:** while the Meta app is in development mode, publishing works for accounts added as
  **Threads Testers** after accepting the tester invitation in the Threads app/web settings. App Review is only required
  to serve external users in Live mode.
- **Redirect URL:** requires an HTTPS URL configured under the Threads API settings (locally, use a temporary HTTPS
  tunnel during the login step, or a VPS domain with Caddy).

Not stated or to confirm in the real test (see [phase4-real-test.md](phase4-real-test.md)):
- Exact codec/container rejection reasons and how `error_message` is formatted for failed video downloads or transcodes.
- Typical video processing time before `status` reaches `FINISHED` (Fanout polls every 15s up to 20 times = 5 minutes).
- Whether `Authorization: Bearer` header works identically on all `graph.threads.net/v1.0/*` endpoints or if any
  endpoint requires `access_token` in the query/body.
- Exact `permalink` availability immediately after `threads_publish`.

## Facebook Page

Checked against the official Meta Graph API docs (`developers.facebook.com`) on 2026-12-05 (Facebook Reels Publishing
API, Page Video API, Page Access Tokens). Re-read before submitting for App Review.

- **OAuth & Page Access Tokens:** reuses the same Meta app (`META_APP_ID` / `META_APP_SECRET`). Supports either
  standard Facebook Login scopes (`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`) or Facebook Login
  for Business (`FACEBOOK_CONFIG_ID` optional). Short-lived user tokens (`expires_in < 30 days`) are exchanged via
  `grant_type=fb_exchange_token` before fetching `/me/accounts` (with fallback to `/me/assigned_pages` for SUAT),
  producing **non-expiring Page Access Tokens** (`expiresAt: null`), one per shared Page.
- **Two video publishing modes:**
  - **Reel (`format: "reel"`, default — 3s to 90s):** 3-step `/{page_id}/video_reels` flow:
    1. `POST /{version}/{page_id}/video_reels` (`upload_phase=start`) → `{ video_id, upload_url }`.
    2. `POST` to `rupload.facebook.com/video-upload/{version}/{video_id}` (`Authorization: OAuth <page_token>`),
       supporting hybrid upload: either `file_url` header (temporary `/media/<token>` link via `apps/media`) or binary
       stream (`offset: 0`, `file_size`, `application/octet-stream`).
    3. `POST /{version}/{page_id}/video_reels` (`upload_phase=finish`, `video_id`, `video_state=PUBLISHED`,
       `description`, optional `title`).
    4. Best-effort `GET /{version}/{video_id}?fields=status,permalink_url`.
  - **Page Video (`format: "video"`, for videos > 90s):** `POST https://graph-video.facebook.com/{version}/{page_id}/videos`
    with `file_url`, `title` and `description` (requires `MEDIA_PUBLIC_URL` / `apps/media`), followed by a brief status
    check at `GET /{version}/{video_id}?fields=status,permalink_url`.
- **Documented limits:** Reels **3 to 90 seconds**, up to **30 Reels per 24 hours** per Page; Page Videos support longer
  videos (> 90s).
- **Development mode & App Review:** while the Meta app is in development mode, publishing works on Pages owned/managed
  by people with roles on the app (Standard Access); App Review / Live mode is only required to publish to external
  users' Pages.
- **Redirect URL:** requires an HTTPS URL registered in Valid OAuth Redirect URIs (locally, use a temporary HTTPS tunnel
  during the login flow, or a VPS domain with Caddy).

Not stated or to confirm in the real test (see [phase4-real-test.md](phase4-real-test.md)):
- Caption length ceiling for `video_reels` `description` is not explicitly stated in Meta's docs (Fanout enforces a
  conservative 2,200-character ceiling).
- Whether `file_url` header on `rupload` works reliably for Reels > 15 MB on the same `apps/media` tunnel used for
  Instagram and Threads.
- Whether a Business-type Meta app requires `FACEBOOK_CONFIG_ID` (Facebook Login for Business) or accepts standard
  `scope=pages_show_list,pages_read_engagement,pages_manage_posts`.
- Exact `status` payload returned by `GET /{video_id}?fields=status,permalink_url` immediately after `finish` (Reels)
  and after `POST graph-video/{page_id}/videos` (Page Videos).
