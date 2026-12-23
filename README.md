# Fanout

Self-hosted app that publishes one video to **YouTube**, **Instagram Reels**, **TikTok**, **Threads** and **Facebook Page** from a single screen.

You upload the video once and write the title and description once. Fanout builds a version for each platform
(rule-based templates, or the Claude API if you opt in), you review them, and you publish now or schedule it.
Everything runs on your own machine or VPS and costs nothing by default.

> **Status: All 5 platforms (YouTube, Instagram Reels, TikTok Inbox/Sandbox, Threads and Facebook Page) implemented and
> validated end-to-end (public TikTok Direct Post awaits the optional TikTok Production audit).** Login, YouTube
> publishing, Instagram Reels publishing (Unified Login, hybrid `rupload` + `apps/media` `video_url`, `remoteRef`
> resume), TikTok publishing (Login Kit v2 Web, live `creator_info`, direct chunked `FILE_UPLOAD`, audit-ready Direct
> Post UX guidelines + validated `Inbox/Draft` mode), Threads publishing (`graph.threads.net`, 60-day auto-refreshing
> tokens, `video_url` via `apps/media`), Facebook Page publishing (Reels 3s–90s via binary `rupload` by default, with
> optional `file_url` for custom VPS domains, plus Page Videos > 90s via `graph-video`), text adaptation, copyable post
> texts, a publish queue with retries, scheduling, post deletion, a status panel and video cleanup work. See the
> acceptance logs in [docs/phase1-run-log.md](docs/phase1-run-log.md), [docs/phase2-run-log.md](docs/phase2-run-log.md),
> [docs/phase3-run-log.md](docs/phase3-run-log.md) and [docs/phase4-run-log.md](docs/phase4-run-log.md).

## How it works

```
Browser ──> web (Next.js) ──> PostgreSQL        posts, targets, encrypted OAuth tokens
                 │
                 └──> Redis (BullMQ queue) ──> worker (Node) ──> platform adapters ──> YouTube API, Instagram API
                                                   │
                                          shared volume with the uploaded videos
```

- **web**: UI and API. Chunked, resumable upload from the browser (5 MB chunks).
- **worker**: takes jobs from the queue, uploads to the platform (resumable protocol, or temporary `video_url` for large
  Instagram Reels), retries with backoff, waits for the quota reset when the daily limit is hit, and cleans up video files.
- **media**: isolated, read-only service that serves temporary unguessable `/media/<token>` video links backed by Redis
  (no database access, no secrets from `.env`).
- **adapters** (`packages/core`): one per platform with `connect`, `publish` and `status`.
- OAuth tokens are stored encrypted (AES-256-GCM). Secrets live only in `.env`.

Repository layout: `apps/web`, `apps/worker`, `apps/media`, `packages/core` (npm workspaces).

## Run locally

Requirements: Docker with Compose, and Node.js 20+ (only to generate the password hash).

1. Copy the config file: `cp .env.example .env`
2. Generate your login hash interactively (no shell quoting issues) and save it into `.env`:
   `npm install && npm run hash-password`
3. Fill the two random secrets in `.env`:
   `openssl rand -base64 48` for `SESSION_SECRET` and `openssl rand -base64 32` for `TOKEN_ENCRYPTION_KEY`.
   Also change `POSTGRES_PASSWORD` (and the same password inside `DATABASE_URL`).
4. Add your Google credentials (see [Create Google credentials](#create-google-credentials-youtube)).
5. Start everything: `docker compose up --build`
6. Open <http://localhost:3000>, log in, go to **Accounts**, connect YouTube, then **New post**.

Notes:

- Only `web` (`WEB_PORT`, default 3000) and loopback-only `media` (`127.0.0.1:3100`) are published on the host.
  PostgreSQL and Redis are reachable only from the other containers, so they never clash with databases you already run.
- The database migration runs automatically when the web container starts.
- Back up the `TOKEN_ENCRYPTION_KEY`: without it the stored tokens are unreadable and you must reconnect accounts.

### Tests

```
npm install
npm run typecheck
npm test -w @fanout/core && npm test -w @fanout/web && npm test -w @fanout/worker
```

The automated tests never call the real YouTube. The publish logic is tested with a simulated adapter, and the
upload protocol against a local fake HTTP server.

## Run on a VPS (HTTPS)

1. Point a DNS record (for example `fanout.example.com`) to the VPS and open ports 80 and 443.
2. In `.env` set `APP_DOMAIN`, `APP_URL=https://fanout.example.com` and
   `GOOGLE_REDIRECT_URI=https://fanout.example.com/api/oauth/youtube/callback`.
3. Start with the production override, which adds Caddy (automatic HTTPS) and stops publishing the web port:
   `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build`
4. Add the same redirect URI to your Google OAuth client.

Only Caddy is exposed to the internet. The session cookie is marked `Secure` in this mode. Keep the VPS firewall
closed for everything except 22, 80 and 443.

### Behind an existing reverse proxy (Docker)

If your VPS already runs a reverse proxy container (such as Caddy) on a shared Docker network, use `docker-compose.proxy.yml`
instead of `docker-compose.prod.yml`. Set `PROXY_NETWORK` in `.env` (defaults to `proxy`), keep `APP_URL` and
`MEDIA_PUBLIC_URL` pointing to `https://fanout.example.com`, and start with:

```bash
docker compose -f docker-compose.yml -f docker-compose.proxy.yml up -d --build
```

Only `web` (network alias `fanout-web`) and `media` (network alias `fanout-media`) join the external proxy network, with
no host ports published; `postgres`, `redis` and `worker` stay on the internal network. Example Caddyfile block:

```caddyfile
fanout.example.com {
	# Large video uploads: no body limit here (the app enforces MAX_UPLOAD_MB).
	request_body {
		max_size 0
	}
	@media path /media/* /robots.txt
	handle @media {
		reverse_proxy fanout-media:3100
	}
	handle {
		encode gzip
		reverse_proxy fanout-web:3000
	}
}
```

## Create Google credentials (YouTube)

You need a Google Cloud project of your own. It is free.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create a project (any name).
2. **APIs & Services > Library**: search for **YouTube Data API v3** and click **Enable**.
3. **Google Auth Platform** (OAuth consent screen): choose **External**, fill the app name and your e-mail.
4. **Data access**: add the scopes `.../auth/youtube.upload` and `.../auth/youtube.readonly`.
5. **Audience**: while the app is in **Testing**, add your own Google account under **Test users**.
6. **Clients > Create client**: type **Web application**. Under **Authorized redirect URIs** add exactly:
   - local: `http://localhost:3000/api/oauth/youtube/callback`
   - VPS: `https://your-domain/api/oauth/youtube/callback`
7. Copy the **Client ID** and **Client secret** into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`,
   then run `docker compose up -d` so the containers read them.

### Refresh tokens expire after 7 days in Testing mode

While the consent screen is in **Testing**, Google expires refresh tokens after **7 days**, so you would have to
reconnect YouTube every week. To fix it, go to **Google Auth Platform > Audience > Publish app** (status
**In production**). For a personal, single-user instance you do not need Google's verification: you accept the
"unverified app" warning once on the consent screen. Check the current wording of this rule in the Google
Identity documentation.

## Connect Instagram (Reels)

Needs an Instagram **professional** account and a Meta developer app owned by a **business portfolio**. The exact
clicks (portfolio, use case, configuration and `config_id`, redirect URL, Instagram Tester) are steps 18 to 26 in
[docs/manual-steps.md](docs/manual-steps.md). Then fill in `.env`:

```
META_APP_ID=            # App settings > Basic (the Meta app)
META_APP_SECRET=
INSTAGRAM_CONFIG_ID=    # from the Unified Login configuration
INSTAGRAM_REDIRECT_URI=http://localhost:3000/api/oauth/instagram/callback
```

Run `docker compose up -d`, open **Accounts > Connect Instagram**, choose the account, and tick Instagram on **New post**.

- Reels are MP4 or MOV, up to 300 MB, 3 seconds to 15 minutes, with the index (`moov`) at the start of the file.
  Fanout checks this when you save the post. Codec, frame rate and resolution are only checked if you install
  `ffprobe` and set `VIDEO_PROBE=ffprobe`.
- **Hybrid upload (`INSTAGRAM_UPLOAD_MODE=auto`):** small videos (up to `INSTAGRAM_RUPLOAD_MAX_MB`, default `15` MB) go
  straight to Meta via `rupload` (no public URL needed). Because Meta's `rupload` fails larger files with synchronous
  timeouts (`ProcessingFailedError`), videos above `15` MB automatically use temporary `/media/<token>` links (`video_url`)
  when `MEDIA_PUBLIC_URL` is configured:
  - **Local (optional tunnel):** run `cloudflared tunnel --url http://localhost:3100`, paste the `https://...trycloudflare.com`
    URL into `MEDIA_PUBLIC_URL` in `.env`, and run `docker compose up -d worker`. Only `apps/media` (bound to `127.0.0.1:3100`)
    is exposed through the tunnel — the admin UI (`web:3000`) stays local.
  - **VPS with Caddy:** set `MEDIA_PUBLIC_URL=https://your-domain` in `.env`. Caddy already routes `/media/*` to `media:3100`.
- The Instagram login is not renewed by Fanout. It normally does not expire. If Meta rejects it, the Accounts and home
  screens say so: reconnect the account.

### Visibility defaults

Fanout always sends the visibility explicitly. The default is **private** (`YOUTUBE_DEFAULT_PRIVACY`), and you can
change it per post on the screen (private, unlisted or public). If the field were omitted, YouTube would default to
public for unverified projects.

## Optional: AI text adaptation

Leave `ANTHROPIC_API_KEY` empty and Fanout uses free, rule-based templates (platform limits, hashtags, tags).
If you set a key, **Generate versions** rewrites the text per platform with the Claude API. The model defaults to
`claude-sonnet-5-5` and can be changed with `ANTHROPIC_MODEL`. If the AI call fails for any reason, Fanout falls
back to the templates, and the platform limits are always re-applied to the result.

## Scheduling, retries and cleanup

- **Scheduling:** a scheduled post becomes a delayed job in Redis and survives restarts.
- **Retries:** network and server errors retry with exponential backoff (5 attempts). Quota errors wait until the
  quota reset (midnight Pacific Time) instead of failing. There is a hard ceiling of 10 attempts in total.
- **Errors** are shown on the post page in plain language, with a **Retry** button.
- **Video cleanup** per post: `now`, `after N days` or `never`. The file is removed only when **every** selected
  platform has published, so a failed platform can still be retried. Abandoned uploads are removed automatically,
  and the code never deletes anything outside `UPLOAD_DIR`.

## Platform approvals

Short version (details and sources in [docs/platform-approvals.md](docs/platform-approvals.md)):

- **YouTube:** you do **not** need an audit to publish. `videos.insert` costs 1 quota unit and has its own bucket of
  **100 uploads per day**, resetting at midnight Pacific Time. A compliance audit / **quota extension** is only
  needed to **raise** that limit. See [docs/audit-checklist.md](docs/audit-checklist.md).
- **Instagram:** for your own account no App Review is needed (Standard Access, you with a role on the app). The app
  must belong to a business portfolio. Business Verification and App Review only matter to go Live or to serve other
  people's accounts. Details and contradictions in the docs: [docs/platform-approvals.md](docs/platform-approvals.md).
- **TikTok:** **Direct Post** requires passing TikTok's official audit (public Terms of Service and Privacy Policy, demo
  video, and six mandatory UX guidelines) before posting publicly; unaudited apps are restricted to `SELF_ONLY` on
  private test accounts. **Inbox/Draft** sends videos to the TikTok mobile app drafts (5 pending shares per 24h, no
  caption or privacy via API). Details: [docs/platform-approvals.md](docs/platform-approvals.md) and
  [docs/tiktok-audit-checklist.md](docs/tiktok-audit-checklist.md).
- **Threads:** uses the *Access the Threads API* use case in the same Meta app (separate `THREADS_APP_ID` /
  `THREADS_APP_SECRET`). Works in development mode with a **Threads Tester** account (no App Review needed for your own
  account). MP4/MOV up to 1 GB and 5 minutes, 500 chars/UTF-8 bytes, 250 posts/24h; requires `MEDIA_PUBLIC_URL` for
  video publishing.
- **Facebook Page:** reuses `META_APP_ID` / `META_APP_SECRET` (`FACEBOOK_CONFIG_ID` optional). Works in development mode
  for Pages you manage (Standard Access). Reels: 3s to 90s, 30/24h (binary `rupload` by default via
  `FACEBOOK_UPLOAD_MODE=rupload`; `auto`/`url` `file_url` modes optional for custom VPS domains); Page Videos (> 90s)
  use `graph-video` and `MEDIA_PUBLIC_URL`.

## Security notes

- Single-user login (bcrypt hash) with a signed, `httpOnly` session cookie (default 90 days via `SESSION_TTL_DAYS`,
  automatically renewed past half its lifetime), and a limit of 5 failed attempts per 15 minutes.
- OAuth tokens are encrypted at rest. `.env` is git-ignored and must never be committed.
- Disconnecting an account revokes the token at Google.
- The app is meant for one person. If you expose it on the internet, use the HTTPS setup above.

## More documentation

- [docs/decisions.md](docs/decisions.md): architecture decisions and why.
- [docs/platform-approvals.md](docs/platform-approvals.md): quotas and approvals per platform.
- [docs/audit-checklist.md](docs/audit-checklist.md): checklist and text for the YouTube quota extension form.
- [docs/tiktok-audit-checklist.md](docs/tiktok-audit-checklist.md): UX guidelines, scope justification and demo checklist for the TikTok Direct Post audit.
- [docs/manual-steps.md](docs/manual-steps.md): what you must do outside the code.
- [docs/phase1-run-log.md](docs/phase1-run-log.md): record of the Phase 1 acceptance run.
- [docs/phase2-real-test.md](docs/phase2-real-test.md): script and open questions for the first real Instagram run.
- [docs/phase2-run-log.md](docs/phase2-run-log.md): record of the Phase 2 acceptance run.
- [docs/phase3-real-test.md](docs/phase3-real-test.md): script and verified findings for the real TikTok run.
- [docs/phase3-run-log.md](docs/phase3-run-log.md): record of the Phase 3 acceptance run (TikTok Sandbox and Inbox/Draft).
- [docs/phase4-real-test.md](docs/phase4-real-test.md): script and verified findings for the real Threads and Facebook Page runs.
- [docs/phase4-run-log.md](docs/phase4-run-log.md): record of the Phase 4 acceptance run (Threads and Facebook Page).

## License

MIT. See [LICENSE](LICENSE).
