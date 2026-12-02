# TikTok Direct Post audit: checklist

Required to publish **public** videos through TikTok's Content Posting API (`Direct Post`). Until an app passes TikTok's
audit, Direct Post is locked to `privacy_level: SELF_ONLY` on private test accounts (`403
unaudited_client_can_only_post_to_private_accounts`). Re-read the current rules on `developers.tiktok.com` before
submitting, because TikTok updates the UX guidelines and audit criteria.

## Mandatory Direct Post UX guidelines (to implement in Phase 3)

TikTok rejects audit submissions that miss any of these UI rules:

- [ ] **Creator info pre-check:** query `POST /v2/post/publish/creator_info/query/` before rendering the TikTok option,
      display the connected creator's nickname and avatar, enforce `max_video_post_duration_sec`, and block submission
      when the creator has reached their daily posting limit.
- [ ] **Explicit privacy choice:** populate the privacy dropdown dynamically from `privacy_level_options` with **no
      pre-selected value** — the user must pick an option explicitly before posting.
- [ ] **Interaction toggles off by default:** render **Allow Comment**, **Allow Duet** and **Allow Stitch** checkboxes
      **unchecked by default**, and disable any option reported as unavailable by `creator_info`.
- [ ] **Commercial content disclosure:** render the commercial content toggle **off by default**; when turned on,
      reveal **Your brand** (`brand_organic_toggle`) and **Branded content** (`brand_content_toggle`).
- [ ] **Dynamic legal consent notice:** show explicit consent wording before posting:
      - default: *"By posting, you agree to TikTok's Music Usage Confirmation."*
      - when **Branded content** is checked: *"By posting, you agree to TikTok's Branded Content Policy and Music Usage
        Confirmation."*
- [ ] **No forced alterations:** do not add watermarks, promotional logos or mandatory text overlays to the video, and
      keep any pre-filled caption editable by the user.

## Outside the code (before submitting)

- [ ] Public website for the app (for example, a free GitHub Pages site for the open-source repository, with no
      personal details) hosting publicly reachable **Terms of Service** and **Privacy Policy** pages.
- [ ] App name, icon, description and HTTPS Redirect URI configured in TikTok for Developers.
- [ ] Only the minimum scopes requested: `user.info.basic`, `video.publish` and `video.upload`.
- [ ] OAuth tokens are stored encrypted, refresh tokens rotate atomically, and disconnecting an account revokes the
      token via `POST /v2/oauth/revoke/`.

## Scope justification draft (adapt to your submission)

> Fanout is a self-hosted publishing tool that lets a creator upload a video once and publish it to their own social
> accounts from a single screen. The creator connects their own TikTok account through Login Kit and explicitly chooses
> every posting option before publishing. Fanout requests only three scopes:
> - `user.info.basic`: displays the connected creator's nickname and avatar on the Accounts and New Post screens so the
>   creator can verify which account will receive the video.
> - `video.publish`: queries `creator_info` to enforce account limits and publishes videos via Direct Post with the
>   caption, privacy level, interaction settings and commercial disclosure explicitly selected by the creator.
> - `video.upload`: provides an optional Inbox/Draft fallback so the creator can send a video to their TikTok app drafts
>   instead of posting directly.
>
> OAuth tokens are encrypted at rest and revoked when the creator disconnects the account. Fanout never posts without
> explicit user action, does not read other users' data, and does not modify or delete existing TikTok videos.

## Demo video recording script

Record a short, continuous screen capture (no personal or client channel names, no private real content):

1. Open **Accounts**, click **Connect TikTok**, complete the Login Kit consent screen, and show the connected creator
   nickname and avatar back in Fanout.
2. Open **New post**, upload a short test video, and show the TikTok panel loaded from `creator_info` (nickname, avatar,
   empty privacy dropdown, interaction checkboxes unchecked, commercial disclosure off).
3. Edit the pre-filled caption, explicitly pick a privacy level from the dropdown, toggle interaction options, and turn
   commercial disclosure on/off to show the legal notice updating dynamically.
4. Click publish, show the upload progress and status polling reaching `PUBLISH_COMPLETE`, and briefly show the uploaded
   video inside TikTok (private/test account is fine for the demo).
5. Optional: show **Disconnect** revoking the account connection.
