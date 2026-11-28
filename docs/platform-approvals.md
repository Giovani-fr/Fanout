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

**To be confirmed in Phase 3.** The Content Posting API has historically required an app review/audit before
posts can be public (unaudited clients are limited to private posts). Do not assume current rules until
re-checked against the official docs.
