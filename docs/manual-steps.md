# What you have to do outside the code

Short list of manual steps. The code cannot do these for you. Detailed instructions are in the README.

## Google Cloud (YouTube)

1. [x] Create a Google Cloud project.
2. [x] Enable **YouTube Data API v3**.
3. [x] Configure the OAuth consent screen (External) with the scopes `youtube.upload` and `youtube.readonly`.
4. [x] Create an OAuth client of type Web application with the redirect URI
       `http://localhost:3000/api/oauth/youtube/callback`.
5. [x] Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.
6. [ ] **Publish the consent screen ("In production")** in Google Auth Platform > Audience. While it is in Testing,
       the refresh token expires after 7 days and you must reconnect YouTube every week.

## Before real use

7. [ ] Change the test login password: run `npm run hash-password -- "new password"`, replace the
       `ADMIN_PASSWORD_HASH` line in `.env` and run `docker compose up -d`.
8. [ ] Back up `.env`, especially `TOKEN_ENCRYPTION_KEY`, somewhere safe (a password manager). Without it the stored
       tokens cannot be decrypted.
9. [ ] Decide the default visibility (`YOUTUBE_DEFAULT_PRIVACY`). It is `private` now.
10. [ ] Optional: create an Anthropic API key and set `ANTHROPIC_API_KEY` if you want AI-written versions. It is
        billed by usage. Without it the free templates are used.

## Only if you move to a VPS

11. [ ] Point a DNS record to the VPS and open ports 80 and 443.
12. [ ] Set `APP_DOMAIN`, `APP_URL` and `GOOGLE_REDIRECT_URI` in `.env` for the domain.
13. [ ] Add the HTTPS redirect URI to the Google OAuth client.
14. [ ] Start with `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`.

## Only if 100 uploads per day is not enough

15. [ ] Re-read the current requirements in the YouTube quota and compliance audit documentation.
16. [ ] Fill the **YouTube API Services - Audit and Quota Extension Form** using the checklist and the justification
        text in [audit-checklist.md](audit-checklist.md).
17. [ ] After approval, raise `YOUTUBE_DAILY_UPLOADS` in `.env`.

This is not needed to publish: the default limit is 100 uploads per day.

## For Phases 2 and 3 (later, not started)

- Instagram: a Meta developer app and an Instagram professional account. Requirements to be checked at the start
  of Phase 2.
- TikTok: a TikTok developer app. Review rules to be confirmed at the start of Phase 3.
