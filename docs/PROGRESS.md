# Progress and open items

_Last updated: 2026-12-14_

## Done

- Backend: schema and migrations, scheduling API, transactional outbox and relayer, BullMQ email, Slack and search workers, Redis Lua rate limiter, SMTP client with `DELIVERY_UNKNOWN` classification, restart recovery, Google OAuth, Slack OAuth, senders with encrypted credentials, Elasticsearch search, Bull Board, OpenAPI.
- Frontend: login, dashboard layout, Scheduled and Sent lists, search, detail modal, compose with CSV/TXT upload, senders and Slack settings.
- Tests: backend unit and integration, live Ethereal, load test, restart-recovery test, frontend component tests, Playwright e2e (mocked API).
- Docker Compose (infrastructure by default, full app with `--profile app`), Dockerfiles, `.env.example` files, README, demo script, sample files.

## Needs input from the repository owner

| Item | Why | What is needed |
|---|---|---|
| Figma design match | Figma returned HTTP 403 | Screenshots or exports of the frames: login, dashboard and sidebar, Scheduled and Sent lists, Compose, modals |
| Real Google sign-in | No OAuth client available | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; redirect URI `http://localhost:4000/api/auth/google/callback` |
| Real Slack alerts | No Slack app available | `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`, and an HTTPS tunnel for the callback |
| Private GitHub repository | `gh` CLI is not installed; the repository owner's approval is required | Approval, plus either `gh` installed and authenticated or a repository created by hand, then the collaborators to invite (Mitrajit, Yadav036) |

## Known limitations

See the "Known limitations" section of the README.
