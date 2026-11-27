# Decisions

Short records of why Fanout is built the way it is.

## Monorepo with npm workspaces
`apps/web`, `apps/worker` and `packages/core`. The web app and the worker share types, adapters, crypto and the
Prisma client through `core`, without publishing a package. Client components import only `@fanout/core/adapt`
so server-only code (Prisma, BullMQ) never reaches the browser bundle.

## Separate worker with BullMQ and Redis
Uploads to a platform can take minutes and must survive restarts, retries and scheduling. A queue gives delayed jobs
(scheduling), exponential backoff and a clear boundary: the web app only enqueues, the worker publishes.

## One adapter per platform
Each platform implements `connect`, `publish` and `status`. Instagram and TikTok are empty stubs in Phase 1 so
adding them later does not touch the queue, the UI or the database model.

## Single-user login
The app is personal. One bcrypt hash in `.env` (base64-encoded so `$` never breaks Docker or dotenv), a signed
`httpOnly` cookie, and an in-memory limit of 5 failures per 15 minutes. No user table, no registration.

## Token encryption
OAuth tokens are encrypted with AES-256-GCM (`v1:<iv>:<tag>:<ciphertext>`) using `TOKEN_ENCRYPTION_KEY`. The version
prefix allows changing the format later. Losing the key means reconnecting accounts.

## Resumable chunked uploads, in two hops
Browser to server: 5 MB chunks with `Content-Range`, resumable through a status request. 5 MB stays below the
10 MB body buffer of the Next.js middleware. Server to YouTube: the official resumable protocol with 8 MB chunks
(a multiple of 256 KB), resume by querying the received range, exponential backoff on 5xx and network errors.
Nothing loads the whole file into memory.

## Visibility is always explicit, default private
Since 2026-11-02 unverified projects are no longer forced to private, and an omitted `privacyStatus` defaults to
public. Fanout always sends it, defaulting to `private`, changeable per post.

## Quota errors wait instead of failing
A quota error is scheduled after the next reset (midnight Pacific Time, DST-aware) with `moveToDelayed`, without
spending a retry attempt. A hard ceiling of 10 total attempts prevents infinite loops.

## Atomic claim
A target moves to `UPLOADING` with a conditional update. Two workers (or a duplicated job) cannot upload the same
video twice. A stale `UPLOADING` state older than 15 minutes can be claimed again.

## Text adaptation: templates first, AI optional
Templates are free and deterministic and always work. The Claude API is opt-in (`ANTHROPIC_API_KEY`), uses
structured output, and any failure falls back to templates. Platform limits are re-applied to AI output. No
server-side model fallback: the app-level fallback to templates is enough and keeps behavior predictable.

## Safe cleanup
Videos are deleted only when every selected platform has published, so failed targets can be retried. Deletion is
restricted to `UPLOAD_DIR`; paths outside it are refused. An hourly sweep handles the "after N days" policy and
abandoned uploads.

## Tests never touch the real platforms
The publish logic runs against a simulated adapter and an in-memory store. The YouTube upload protocol runs against
a local fake HTTP server. Real publishing is a manual check, never an automated test.

## Docker
Postgres and Redis are not published on the host, only the web port (`WEB_PORT`). The production override adds
Caddy for automatic HTTPS and removes the web port mapping.

## Known limits
- The quota counter in the panel is an estimate: it counts only uploads made through Fanout.
- Rate limiting of login attempts is in memory and resets when the web container restarts.
- Instagram and TikTok limits in `packages/core/src/adapt.ts` are placeholders to be re-checked in Phases 2 and 3.
