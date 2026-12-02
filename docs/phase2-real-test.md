# Phase 2: real Instagram test

Every automated test runs against a local fake. This is the script for the first real run, and the list of things the
docs did not settle. Step 1 (Unified Login) succeeded on 2026-12-02; steps 2 to 5 (real Reel upload and publishing) are
still pending. Fill in the remaining rows in the "Result" column as they are verified.

Do the steps in [manual-steps.md](manual-steps.md) (18-26) first.

## Order

1. **Connect.** (Done on 2026-12-02) Accounts > Connect Instagram. Expect: the Meta login (Instagram or Facebook), the
   choice of portfolio and account, then back on Accounts with `@your_account` and "Login does not expire".
2. **Shortest post.** A 5 to 10 second, vertical MP4 (H.264 + AAC, "fast start"), about 5 MB. New post, only Instagram.
3. **Grow.** 30 MB, then 100 MB, then close to 300 MB. Write down at which size anything breaks, and where
   (our request, a proxy, Instagram). The upload is one request, so a limit may show up as a timeout.
4. **Failure checks.** A file with the index at the end (expect Fanout to refuse it on the screen), and a WebM.
5. **Retry.** Stop the worker in the middle of an upload (`docker compose stop worker`), start it again, press Retry.
   Expect it to continue from the bytes already sent, not start over.

## Things the docs did not settle (the code assumes the answer in brackets)

| # | Question | Where it matters | Result |
|---|---|---|---|
| 1 | Does `state` come back on the redirect when the login URL has `config_id`? [yes] | login: "Invalid login state" means no | Yes — returned intact and validated (2026-12-02). |
| 2 | Is `redirect_uri` accepted in the code exchange? [yes, identical to the login URL] | connect fails with an OAuth error if not | Yes — accepted identical to the login URL (2026-12-02). |
| 3 | Error text of a used or expired code. The code looks for "authorization code has been used / has expired" or "verification code" [guess] | only changes the message shown | |
| 4 | Can `permalink` be read with this token? [maybe; if not, the post still counts as published with a generic link] | link shown after publishing | |
| 5 | Does `http://localhost` work as the redirect URL? | manual step 24 | No — Meta panel refused both `http://localhost` and `https://localhost`; worked over HTTPS via a temporary tunnel (`trycloudflare.com`) (2026-12-02). |
| 6 | Token expiry offered by the configuration, and the permissions it really grants | connect, publish | SUAT with "Never" expiration (`expires_in` absent; Fanout showed "Login does not expire."). Effective publish permissions still to be confirmed on the first upload (2026-12-02). |
| 7 | On resume: `offset` = bytes received and `file_size` = the whole file? [assumed] | retry of an interrupted upload | |
| 8 | Can one request carry up to 300 MB? [assumed: the docs show only this] | step 3 above | |
| 9 | Header scheme: docs mix `Bearer` and `OAuth`. Fanout uses `Bearer` on graph and `OAuth` on rupload | any 400/401 on those calls | `Bearer` on `graph.facebook.com` v27.0 confirmed at login (`/me/assigned_instagram_accounts`); `OAuth` on `rupload` still to be confirmed on the first upload (2026-12-02). |
| 10 | Daily limit: the docs say 100 in one place and 50 in another. Fanout does not check it, so Meta's answer is what you see | many posts in a day | |
| 11 | Does a published Reel need `share_to_feed` or other options? Not sent | how it appears on the profile | |

## Plan B if the upload through rupload does not work

`apps/media` is kept for this. It serves a temporary public link (`/media/<token>`) so Instagram can download the
video itself (`video_url`), which needs a public address (named tunnel or domain). Nothing uses it today. Decide after
this test: remove it, or wire it as a fallback. Its container build, health check (`Up (healthy)`), and the
`CONSUME_LUA` script in `redisGrantStore` against the real Redis container (`fanout-redis-1`) were verified on
2026-12-02: cap enforcement (2 hits allowed, 3rd returns `null`), `revoke`, and TTL expiration all passed with 0
leftover keys.
