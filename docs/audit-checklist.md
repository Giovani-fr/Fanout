# YouTube quota extension: checklist

You only need this to **raise the daily limit** (default: 100 `videos.insert` calls per day). It is **not** required
to publish. Re-read the current requirements first, because Google changes them:

- [Quota and compliance audits](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits)
- [Quota costs](https://developers.google.com/youtube/v3/determine_quota_cost)
- [Developer policies](https://developers.google.com/youtube/terms/developer-policies)

## Before you apply

- [ ] The Google Cloud project is yours and the YouTube Data API v3 is enabled.
- [ ] The OAuth consent screen has the app name, a support e-mail, and (if you publish it) a privacy policy URL.
- [ ] The scopes are the minimum: `youtube.upload` and `youtube.readonly`. Remove any you do not use.
- [ ] You have real usage numbers: how many videos per day you need, and why 100 is not enough.
- [ ] The app only uploads videos the signed-in owner chose to upload. No scraping, no bulk actions on other channels.
- [ ] Tokens are stored encrypted and can be revoked: disconnecting an account in Fanout revokes the token.
- [ ] You can explain how a user deletes their data (disconnect the account, delete the posts).
- [ ] You can show the app running (a short screen recording of the flow works well). Do not include personal channel
      names or private videos in it.

## Justification text (adapt to your numbers)

> Fanout is a self-hosted tool that lets one creator publish the same video to several platforms from a single
> screen. The creator signs in with their own Google account, uploads a video, reviews the title and description,
> and chooses the visibility. The app then calls `videos.insert` once per video using the resumable upload protocol.
> It requests only the `youtube.upload` and `youtube.readonly` scopes. `youtube.readonly` is used to show which
> channel is connected. OAuth tokens are stored encrypted, are used only to upload the creator's own videos, and are
> revoked when the creator disconnects the account. The app does not read other users' data, does not modify or
> delete existing videos, and does not use the API for anything other than uploading the creator's videos. We request
> a higher daily limit of [N] uploads because [your reason, with numbers, for example: scheduled publishing of
> [N] videos per day across [M] channels].

## Fields to prepare for the form

- Project number and OAuth client ID (from the Google Cloud Console).
- Contact e-mail you read regularly: Google may ask follow-up questions.
- Requested daily limit and the justification above.
- Link or recording showing the OAuth consent screen and the upload flow.
- Link to the privacy policy, if you published the app.

## After you apply

- [ ] Answer follow-up questions quickly: unanswered cases are closed.
- [ ] Keep `YOUTUBE_DAILY_UPLOADS` in `.env` at the current limit until the extension is granted, then raise it so the
      panel estimate matches.
