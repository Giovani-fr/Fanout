# Phase 1: acceptance run

Record of the "done" criterion: with `docker compose up` the user logs in, connects YouTube, uploads a short video,
generates the versions, publishes it as non-public and sees the link in the panel.

Run date: 2026-11-27, local Docker Compose. Times are UTC. Channel name replaced by "My Channel"; the video ID and
link are omitted. No screenshots are included on purpose.

## Environment

```
$ docker compose ps
fanout-postgres-1   Up (healthy)   5432/tcp          (not published on the host)
fanout-redis-1      Up (healthy)   6379/tcp          (not published on the host)
fanout-web-1        Up (healthy)   0.0.0.0:3000->3000/tcp
fanout-worker-1     Up (healthy)   3001/tcp          (internal only)
```

Migration `20261127000000_init` applied on web start.

## Automated smoke test (no YouTube involved)

| Step | Result |
|---|---|
| `GET /api/health` | `{"status":"ok","service":"web"}` |
| `GET /accounts` without login | 307 redirect to login |
| Login with a wrong password | 401 |
| Login with the right password | 200 |
| `GET /accounts` with login | 200 |
| Chunked upload, 7 MB in 2 chunks | `RECEIVING` after the first chunk, `COMPLETE` after the second |
| Generate versions (templates) | YouTube, Instagram and TikTok versions returned, default privacy `private` |

## Manual run against the real YouTube API

Done by the owner of the Google Cloud project, from the browser.

1. Logged in on `http://localhost:3000`.
2. **Accounts > Connect YouTube**: Google consent screen, account stored as "My Channel" with scopes
   `youtube.upload` and `youtube.readonly`. Tokens are stored encrypted.
3. **New post**: uploaded a video of about 54 MB (56,421,267 bytes), generated the versions, reviewed them and chose
   the visibility **unlisted** on the screen (the default is `private`; the choice was made by the user).
4. **Publish now**. The post page showed the target as uploading with progress, then published with the link.

## Worker log

```
2026-11-27T18:09:55Z [worker] Fanout worker up (concurrency 2), health on :3001
2026-11-27T18:28:28Z [worker] job 1 published
```

## Database state after the run

```
PostTarget: platform=YOUTUBE status=PUBLISHED progress=100 attempts=1 privacy=unlisted errorCode=(none)
Post:       cleanupPolicy=NEVER scheduled=false videoDeleted=false
```

Timeline: post created at 18:28:06, published at 18:28:28 (about 22 seconds for the whole upload and the
publication). One attempt, no retries, no errors.

## What this run does and does not prove

Proven: login, OAuth connection, resumable upload from the browser, the queue and the worker with real PostgreSQL
and Redis, the resumable upload to YouTube, the explicit privacy setting, and the published status with the link.

Not exercised in this run:

- scheduled publishing (delayed job),
- retries and quota waits against the real API (covered only by tests with a simulated adapter and a fake server),
- the "Retry" button after an error,
- video cleanup with the `now` and `after N days` policies (this run used `never`),
- the AI text adaptation (no API key configured),
- the production compose with Caddy and HTTPS.
