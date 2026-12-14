# Progress and open items

_Last updated: 2026-12-14_

## Done

- Backend: schema and migrations, scheduling API, transactional outbox and relayer, BullMQ email, Slack and search workers, Redis Lua rate limiter (reservations idempotent per email and window), SMTP client with `DELIVERY_UNKNOWN` classification, restart recovery, Google OAuth, Slack OAuth, senders with encrypted credentials, Elasticsearch search, Bull Board, OpenAPI.
- Frontend: login, dashboard layout, Scheduled and Sent lists, search, detail modal, compose with CSV/TXT upload, senders and Slack settings.
- Tests: backend unit and integration, live Ethereal, load test, restart-recovery test, frontend component tests, Playwright e2e (mocked API).
- Security: Nodemailer upgraded 7.0.13 → 10.6.7, fixing all published Nodemailer advisories.
- Owner-completed: `ADMIN_EMAILS` set and Bull Board verified; Google client secret rotated and login retested; Slack disconnect, reconnect and test message verified live.
- Private GitHub repository `Soumya-Hugar05/reachinbox-email-scheduler` created by the owner; `main` pushed. The owner invited the collaborators (Mitrajit, Yadav036) through GitHub settings.
- Docker Compose (infrastructure by default, full app with `--profile app`), Dockerfiles, `.env.example` files, README, demo script, sample files.

## Verified live by the owner (2026-12-14)

- Google OAuth sign-in, with name, email and avatar in the header
- Ethereal SMTP sending with multiple sender accounts; sent-email previews
- CSV upload and scheduling
- Elasticsearch recipient search
- Slack OAuth connection to the *ReachInbox Testing* workspace, channel #rate-limit-alerts
- Manual Slack test notification
- Hourly rate limit: 5 recipients with a limit of 2 per hour → 2 sent, 3 moved to the next window, and an automatic "Email Rate Limit Reached" message in Slack

## Fixed during the final review

- **Rate-limit double counting.** An email that ran again in the same window (retry after a temporary SMTP failure, or a job re-run after stalled-job recovery) reserved and counted a second slot. Under load this pushed one extra email into the next window (a load-test run showed 749 sent / 251 rate-limited instead of 750 / 250), and it explains an intermittent worker-test failure where a rate-limited email had an earlier attempt. Reservations are now idempotent per email and window inside the atomic Lua script. Two regression tests were added; the worker one fails without the fix.

- **Docker app crashed at startup.** `backend/.env` (shared with local development) sets `NODE_ENV=development`, which made the logger load `pino-pretty`, a dev-only dependency missing from the production image. `docker-compose.yml` now forces `NODE_ENV=production` for the API and worker.
- **nginx kept a stale API address** after the API container was recreated (502 on `/api`). `frontend/nginx.conf` now resolves the API through Docker's DNS at request time; verified by recreating the API container while the proxy kept working.

- **"New Ethereal inbox" failed after the first one in a long-running API process** ("A sender with this Ethereal email address already exists"). Nodemailer's `createTestAccount()` caches the first test account for the life of the process (`ETHEREAL_CACHE`, default on; present in Nodemailer 7 and 10). It went unnoticed in development because the dev server restarts on every code change. Caching is now disabled for each account creation; the duplicate-address check is unchanged. A regression test creates three Ethereal senders in one process (fails without the fix with 201, 409, 409) and checks that a genuinely duplicate address is still rejected. Verified live in the Docker API container: two consecutive calls returned two different real Ethereal accounts.

## Verified in the full Docker app (2026-12-14)

- Automatic: all infrastructure and the API healthy, migrations applied, data preserved (users, sessions, emails, senders, Slack connection), Elasticsearch in sync (10 / 10), 0 errors in API and worker logs, no credentials in logs, `/api` and `/admin` proxied through nginx.
- The Docker worker sent the 2 emails an earlier campaign had moved into the next hour at the window start, 2 s apart, with Ethereal previews, and moved the 5th to the following hour.
- Confirmed by the owner in the browser: Google login and session, preserved Scheduled/Sent data, Bull Board, Slack test message, recipient search.
- **End-to-end campaign through Docker (step E), passed with a campaign limit of 1 per hour:** new Ethereal sender "Final Docker Test", 5 recipients, start 15:27 UTC. Email 1 sent via Ethereal at 15:27:02; emails 2–5 marked `RATE_LIMITED` and moved to 16:00, 17:00, 18:00 and 19:00 UTC; the automatic Slack alert (campaign limit) was recorded at 15:27:02.121 and delivered at 15:27:02.632. Cross-checked: Redis counters exactly 1 per window for sender and campaign, BullMQ 1 completed and 4 delayed (0 failed), worker log without warnings or errors. (The test was planned with a limit of 2; the campaign was submitted with 1, and the system behaved exactly as configured.)

## Needs input from the repository owner

| Item | Why | What is needed |
|---|---|---|
| Figma design match | Figma returned HTTP 403 | Screenshots or exports of the frames, or a note in the submission that the file was not accessible |
| Demo recording | Must be recorded by the owner | Follow `docs/DEMO.md` |
| Collaborator access | Invitations must be accepted | Check Settings → Collaborators on GitHub |

## Known limitations

- Prisma 6.19.3 advisories in its CLI configuration loader (fix requires Prisma 7); see "Security" in the README.
- See also the "Known limitations" section of the README.
