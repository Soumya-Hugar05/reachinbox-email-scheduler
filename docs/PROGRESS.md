# Progress and open items

_Last updated: 2026-12-14_

## Done

- Backend: schema and migrations, scheduling API, transactional outbox and relayer, BullMQ email, Slack and search workers, Redis Lua rate limiter (reservations idempotent per email and window), SMTP client with `DELIVERY_UNKNOWN` classification, restart recovery, Google OAuth, Slack OAuth, senders with encrypted credentials, Elasticsearch search, Bull Board, OpenAPI.
- Frontend: login, dashboard layout, Scheduled and Sent lists, search, detail modal, compose with CSV/TXT upload, senders and Slack settings.
- Tests: backend unit and integration, live Ethereal, load test, restart-recovery test, frontend component tests, Playwright e2e (mocked API).
- Security: Nodemailer upgraded 7.0.13 → 10.6.7, fixing all published Nodemailer advisories.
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

## Needs input from the repository owner

| Item | Why | What is needed |
|---|---|---|
| Figma design match | Figma returned HTTP 403 | Screenshots or exports of the frames, or a note in the submission that the file was not accessible |
| Bull Board access | `ADMIN_EMAILS` is empty in `backend/.env` | Add your Google login email, then restart the API |
| Google client secret rotation | The secret was pasted into a chat | Reset it in Google Cloud Console and update `backend/.env` |
| Demo recording | Must be recorded by the owner | Follow `docs/DEMO.md` |

## Known limitations

- Prisma 6.19.3 advisories in its CLI configuration loader (fix requires Prisma 7); see "Security" in the README.
- See also the "Known limitations" section of the README.
