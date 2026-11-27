# Fanout

Self-hosted app that publishes one video to **YouTube**, **Instagram Reels** and **TikTok** from a single screen.

You upload the video once and write the title and description once. Fanout builds a version for each platform
(rule-based templates, or the Claude API if you opt in), you review them, and you publish now or schedule it.
Everything runs on your own machine or VPS and costs nothing by default.

> **Status: Phase 1.** Login, YouTube connection, resumable upload, per-platform text adaptation, a publish queue
> with retries, scheduling, a status panel and video cleanup are working. Instagram and TikTok are empty adapters
> and are planned for later phases.

## How it works

```
Browser ──> web (Next.js) ──> PostgreSQL        posts, targets, encrypted OAuth tokens
                 │
                 └──> Redis (BullMQ queue) ──> worker (Node) ──> platform adapters ──> YouTube API
                                                   │
                                          shared volume with the uploaded videos
```

- **web**: UI and API. Chunked, resumable upload from the browser (5 MB chunks).
- **worker**: takes jobs from the queue, uploads to the platform with a resumable protocol, retries with backoff,
  waits for the quota reset when the daily limit is hit, and cleans up video files.
- **adapters** (`packages/core`): one per platform with `connect`, `publish` and `status`.
- OAuth tokens are stored encrypted (AES-256-GCM). Secrets live only in `.env`.

Repository layout: `apps/web`, `apps/worker`, `packages/core` (npm workspaces).

## Run locally

Requirements: Docker with Compose, and Node.js 20+ (only to generate the password hash).

1. Copy the config file: `cp .env.example .env`
2. Generate your login hash and paste the printed line into `.env`:
   `npm install && npm run hash-password -- "your password"`
3. Fill the two random secrets in `.env`:
   `openssl rand -base64 48` for `SESSION_SECRET` and `openssl rand -base64 32` for `TOKEN_ENCRYPTION_KEY`.
   Also change `POSTGRES_PASSWORD` (and the same password inside `DATABASE_URL`).
4. Add your Google credentials (see [Create Google credentials](#create-google-credentials-youtube)).
5. Start everything: `docker compose up --build`
6. Open <http://localhost:3000>, log in, go to **Accounts**, connect YouTube, then **New post**.

Notes:

- Only the web app is published on the host (`WEB_PORT`, default 3000). PostgreSQL and Redis are reachable only from
  the other containers, so they never clash with databases you already run.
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
- **Instagram:** to be checked in Phase 2 against the current Graph API docs.
- **TikTok:** **to be confirmed in Phase 3.** Do not assume current rules before re-reading the official docs.

## Security notes

- Single-user login (bcrypt hash) with a signed, `httpOnly` session cookie, and a limit of 5 failed attempts per
  15 minutes.
- OAuth tokens are encrypted at rest. `.env` is git-ignored and must never be committed.
- Disconnecting an account revokes the token at Google.
- The app is meant for one person. If you expose it on the internet, use the HTTPS setup above.

## More documentation

- [docs/decisions.md](docs/decisions.md): architecture decisions and why.
- [docs/platform-approvals.md](docs/platform-approvals.md): quotas and approvals per platform.
- [docs/audit-checklist.md](docs/audit-checklist.md): checklist and text for the YouTube quota extension form.
- [docs/manual-steps.md](docs/manual-steps.md): what you must do outside the code.
- [docs/phase1-run-log.md](docs/phase1-run-log.md): record of the Phase 1 acceptance run.

## License

MIT. See [LICENSE](LICENSE).
