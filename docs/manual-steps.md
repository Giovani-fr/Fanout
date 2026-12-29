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

7. [x] Change the test login password: run `npm run hash-password` (interactive prompt; updates `ADMIN_PASSWORD_HASH`
       in `.env`) and run `docker compose up -d web`.
8. [ ] Back up `.env`, especially `TOKEN_ENCRYPTION_KEY`, somewhere safe (a password manager). Without it the stored
       tokens cannot be decrypted.
9. [ ] Review default YouTube visibility: the **New post** screen defaults to **Public** and remembers your last choice
       in `localStorage`; `YOUTUBE_DEFAULT_PRIVACY` in `.env` remains the server-side fallback (default `private`).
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

## Instagram (Phase 2): Meta developer app

The app uses **Instagram API with Unified Login** (log in with Instagram, no Facebook Page). In the Meta panel of a
new app it is the only recommended setup, and it needs the app to be owned by a **business portfolio**.
Menu names are the ones in Meta's docs of 2026-11-27 and may differ slightly in your panel: tick each step when done.

18. [x] Have an Instagram **professional** account (Business or Creator). A personal account is refused.
19. [x] Create the business portfolio **Fanout Dev** (Meta Business Suite > Settings), or use it if it exists.
        Meta's Facebook Login for Business page says the app's portfolio "needs to be separate from the business portfolio
        owned by your business client". Confirmed in practice (2026-12-02): the panel accepted linking the app to the
        same business portfolio that already holds the Instagram account.
20. [x] In developers.facebook.com, create the app (type **Business**) and make the portfolio **Fanout Dev** its owner.
        Without a portfolio the tab "API setup with Unified login" does not appear.
21. [x] Add the Instagram use case: **Use cases > Manage messaging & content on Instagram > Customize**.
22. [x] Make sure the Instagram account belongs to a portfolio you control (the client picks the portfolio at login,
        and the token belongs to it). Whether a portfolio with one single account works is not stated in the docs.
23. [x] **API setup with Unified login > Configure your app > Create new configuration**:
        - permissions: `instagram_basic` and `instagram_content_publish` (the ad-account permissions in the default
          list can be removed or skipped);
        - token type: **System-user access token**, expiration **never** if offered (otherwise note the choice:
          with 60 days there is no automatic renewal and Fanout will ask you to reconnect);
        - **Use this configuration**, then set the **Redirect URL** and **Save**.
24. [x] Redirect URL. The docs ask for an HTTPS address you control; plain `http://localhost` is tried first:
        `http://localhost:3000/api/oauth/instagram/callback`. If the panel refuses it, choose between a domain
        with Caddy (see "Run on a VPS" in the README) and a **named** Cloudflare tunnel (a quick tunnel changes URL on
        every start, so it does not fit a fixed redirect). Record here what happened: Meta refused both
        `http://localhost` and `https://localhost`, requiring an HTTPS URL on a valid domain. A quick Cloudflare tunnel
        (`cloudflared tunnel --url http://localhost:3000`) worked for the login step itself (opening Fanout via the
        tunnel URL so the `state` cookie returns on the same host), and can be closed afterward because the system-user
        token does not expire. For publishing Reels locally via `video_url` (now the default whenever `MEDIA_PUBLIC_URL`
        is set, avoiding `rupload` HTTP 400 failures), point an optional tunnel only at `apps/media`
        (`cloudflared tunnel --url http://localhost:3100`) and set `MEDIA_PUBLIC_URL` in `.env`.
25. [x] Copy the **config ID** (it is not a secret) and, from **App settings > Basic**, the **App ID** and **App secret**
        (the Meta app ones, not an "Instagram app"). In `.env`: `INSTAGRAM_CONFIG_ID`, `META_APP_ID`, `META_APP_SECRET`,
        `INSTAGRAM_REDIRECT_URI` (identical to the Redirect URL). Then `docker compose up -d`.
26. [x] While the app is in **development mode**, give yourself a role on the app and add the Instagram account as an
        **Instagram Tester** (App roles > Roles > add people > Instagram Testers), then accept the invitation in
        Instagram on the web (Settings > Apps and websites > Tester invites). Your own account works with Standard
        Access: no App Review is needed.
27. [ ] Later, only if you want to take the app **Live** or serve other people's accounts: Business Verification and
        App Review with Advanced Access (not needed for your own account).

Real test: follow [phase2-real-test.md](phase2-real-test.md). Login succeeded on 2026-12-02; first real video publish
is still pending.

## TikTok (Phase 3: Sandbox OAuth, creator_info and Inbox validated)

The app uses **Login Kit (Web)** and the **Content Posting API v2** (`Direct Post` + optional `Inbox/Draft`, direct
chunked `FILE_UPLOAD`). Menu names reflect TikTok for Developers docs as of 2026-12-02 and may differ slightly in your
portal.

28. [x] Create a **TikTok for Developers** account (`developers.tiktok.com`) and create a new app. Confirmed in
        practice (2026-12-23): Sandbox setup requires a 1024×1024 **App icon**, a **Description**, and `https://` URLs
        for **Terms of Service** and **Privacy Policy**.
29. [x] Add the **Login Kit** (Web) and **Content Posting API** products, requesting only the scopes `user.info.basic`,
        `video.publish` and `video.upload`. Confirmed in practice (2026-12-23): under **Platforms**, leave **only
        `Web`** checked (do **not** check `Desktop`, which forces `localhost`/`127.0.0.1` in the Redirect URI).
30. [x] Configure the **Redirect URI** under Login Kit (Web). Login Kit for Web requires an absolute `https://` URL and
        refuses `http://localhost`; locally, use a temporary HTTPS tunnel (such as `cloudflared tunnel --url
        http://localhost:3000`) only during the login step, or use your VPS domain with Caddy.
31. [x] Create a **Sandbox** in the developer portal and add your TikTok target user (up to 10 test accounts). Confirmed
        in practice (2026-12-23): **Inbox (Draft)** mode works on a **public** account in Sandbox; unaudited Direct Post
        remains restricted to `SELF_ONLY` on private test accounts.
32. [x] Copy the **Client Key**, **Client Secret** and redirect URI into `.env` (`TIKTOK_CLIENT_KEY`,
        `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI`, plus optional `TIKTOK_PUBLISH_MODE=direct|inbox`) and run
        `docker compose up -d`.
33. [ ] Later, when ready to unlock public **Direct Post** in **Production**, complete **two separate approvals** in
        the TikTok for Developers portal (see [tiktok-audit-checklist.md](tiktok-audit-checklist.md)):
        - **(1) App Review (Production):** verify your domain under **URL properties**, make sure the public landing
          page at `/` plus `/terms` and `/privacy` are publicly reachable over HTTPS, and submit the Production app
          review with a **Sandbox demo video** showing Login Kit OAuth and the posting flow.
        - **(2) Content Posting API — Direct Post Audit:** click the separate **`Apply`** button inside
          **Products → Content Posting API** to pass the Direct Post audit and remove the
          `unaudited_client_can_only_post_to_private_accounts` restriction (enabling public Direct Posts on public
          accounts).

Real test: Sandbox OAuth v2, `creator_info` and **Inbox (Draft)** validated on 2026-12-23 — see
[phase3-run-log.md](phase3-run-log.md) and [phase3-real-test.md](phase3-real-test.md). Public Direct Post awaits
Production App Review + Content Posting API Direct Post Audit (step 33).

## Threads (Phase 4: code written, not yet tested on real Threads)

The app uses the **Meta Threads API** (`graph.threads.net`) inside the same Meta developer app used for Instagram, with
its own **Access the Threads API** use case and Threads App ID/Secret. Menu names reflect Meta's docs as of 2026-12-05
and may differ slightly in your panel.

34. [ ] In `developers.facebook.com`, open your existing Meta app (the same app from Phase 2) and add the use case
        **Access the Threads API** (**Use cases > Add use cases > Access the Threads API > Customize**).
35. [ ] Under **Access the Threads API > Customize > Permissions**, add `threads_basic` and `threads_content_publish`.
36. [ ] Open **Access the Threads API > Settings**:
        - copy the **Threads App ID** and **Threads App Secret** (they are separate from `META_APP_ID` /
          `META_APP_SECRET`);
        - add the **Redirect Callback URL** (must be HTTPS; locally, use a temporary HTTPS tunnel such as
          `cloudflared tunnel --url http://localhost:3000` during login, or your VPS domain with Caddy), e.g.
          `https://<your-host>/api/oauth/threads/callback`;
        - fill in the required Uninstall / Delete callback URLs if the panel asks for them (can point to your domain).
37. [ ] While the app is in **development mode**, add your Threads account as a **Threads Tester** (**App roles >
        Roles > Add People > Threads Testers**), then open Threads (Settings > Account > Website permissions >
        Invitations) and **accept** the tester invitation.
38. [ ] Put `THREADS_APP_ID`, `THREADS_APP_SECRET` and `THREADS_REDIRECT_URI` in `.env`. Because Threads video
        publishing requires a public `video_url`, also make sure `MEDIA_PUBLIC_URL` points to `apps/media` over HTTPS
        (e.g. a tunnel to `http://localhost:3100` locally, or Caddy on a VPS). Then run `docker compose up -d`.

Real test: follow [phase4-real-test.md](phase4-real-test.md). Nothing in Fanout has touched the real Threads API yet.

## Facebook Page (Phase 4: code written, not yet tested on real Facebook)

The app publishes to **Facebook Pages** (Reels 3s–90s and Page Videos > 90s) using the same Meta developer app
(`META_APP_ID` / `META_APP_SECRET`). Menu names reflect Meta's docs as of 2026-12-05 and may differ slightly in your
panel.

39. [ ] In `developers.facebook.com`, open your existing Meta app (the same app from Phase 2) and add/customize the use
        case that exposes Page management permissions (`pages_show_list`, `pages_read_engagement`,
        `pages_manage_posts`).
40. [ ] Configure the **Valid OAuth Redirect URI** (`https://<your-host>/api/oauth/facebook/callback`). Meta requires
        HTTPS; locally, use a temporary HTTPS tunnel (`cloudflared tunnel --url http://localhost:3000`) during the login
        step, or your VPS domain with Caddy.
41. [ ] If the panel requires **Facebook Login for Business** configurations for your Business-type app, create a
        configuration granting `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`, and copy its ID
        into `FACEBOOK_CONFIG_ID` in `.env` (otherwise leave `FACEBOOK_CONFIG_ID` empty to use standard OAuth scopes).
42. [ ] Set `FACEBOOK_REDIRECT_URI` (and optional `FACEBOOK_CONFIG_ID`, `FACEBOOK_UPLOAD_MODE`,
        `FACEBOOK_RUPLOAD_MAX_MB`) in `.env`. For Reels > 15 MB or Page Videos (> 90s), ensure `MEDIA_PUBLIC_URL` points
        to `apps/media` over HTTPS. Run `docker compose up -d`.
43. [ ] While the app is in **development mode**, make sure your Facebook account has a role on the app and Full Control
        / content publishing access on the target Facebook Page.

Real test: follow [phase4-real-test.md](phase4-real-test.md). Nothing in Fanout has touched the real Facebook API yet.
