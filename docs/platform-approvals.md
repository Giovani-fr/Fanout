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

To be checked in Phase 2 against the current Instagram Graph API (Content Publishing) docs.

## TikTok

**To be confirmed in Phase 3.** The Content Posting API has historically required an app review/audit before
posts can be public (unaudited clients are limited to private posts). Do not assume current rules until
re-checked against the official docs.
