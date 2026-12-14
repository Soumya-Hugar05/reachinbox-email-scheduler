# ReachInbox — Email Scheduler Service & Dashboard

A full-stack email scheduler: users sign in with Google, upload a recipient list, and schedule a campaign. Emails are sent over SMTP (Ethereal for testing) by BullMQ workers with per-sender hourly limits, a minimum gap between sends, restart recovery and Slack alerts when a limit is hit.

- **Backend:** Node 22, TypeScript (strict), Express 5, PostgreSQL + Prisma, BullMQ + Redis, Nodemailer 10, Elasticsearch, Bull Board, Zod
- **Frontend:** React 19, Vite, TypeScript, Tailwind CSS v4, React Router, TanStack Query, Lucide, Papa Parse
- **Tests:** Vitest, Supertest, Testing Library, Playwright, plus load and restart-recovery scripts

**Live demo:** https://reachinbox.tail8e5a0e.ts.net (sign in with any Google account; see [Public demo deployment](#public-demo-deployment)).

> **Status, stated plainly**
> - The Figma file returned HTTP 403 and **could not be inspected**. The UI uses a neutral placeholder design built on central design tokens (`frontend/src/index.css`). It does **not** claim to match Figma. Share screenshots or exports of the frames and the tokens and layout can be aligned.
> - Google OAuth and Slack OAuth were **verified live** with real credentials on 2026-12-14: Google sign-in, Slack connect, Slack test message and an automatic rate-limit alert in a real Slack channel (see [Test results](#test-results)).

---

## Contents

1. [Architecture](#architecture)
2. [Quick start](#quick-start)
3. [Configuration](#configuration)
4. [Google, Slack and Ethereal setup](#google-slack-and-ethereal-setup)
5. [How scheduling works](#how-scheduling-works)
6. [API](#api)
7. [Testing](#testing)
8. [Test results](#test-results)
9. [Requirement mapping](#requirement-mapping)
10. [Public demo deployment](#public-demo-deployment)
10. [Security](#security)
11. [Known limitations](#known-limitations)
12. [Project layout](#project-layout)

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React dashboard]
  end

  subgraph API["API process (Express)"]
    Routes[REST routes<br/>auth · senders · emails · slack]
    BB[Bull Board<br/>/admin/queues]
  end

  subgraph Worker["Worker process(es)"]
    Relayer[Outbox relayer<br/>LISTEN/NOTIFY]
    EW[Email worker<br/>WORKER_CONCURRENCY]
    SW[Slack worker]
    SSW[Search sync worker]
  end

  PG[(PostgreSQL<br/>source of truth<br/>+ transactional outbox)]
  R[(Redis<br/>BullMQ queues<br/>rate-limit counters, Lua)]
  ES[(Elasticsearch<br/>search read model)]
  SMTP[[SMTP / Ethereal]]
  SLACK[[Slack incoming webhook]]
  GOOGLE[[Google OAuth]]

  UI -- "cookie session + CSRF" --> Routes
  Routes -- "one transaction:<br/>campaign + emails + outbox" --> PG
  Routes -- "fast path: publish" --> R
  PG -- "pg_notify" --> Relayer
  Relayer -- "deterministic job ids" --> R
  R --> EW
  EW -- "reserve slot (Lua)" --> R
  EW -- "claim row FOR UPDATE" --> PG
  EW --> SMTP
  EW -- "limit hit → outbox" --> PG
  R --> SW --> SLACK
  R --> SSW --> ES
  Routes -- "search (user-scoped)" --> ES
  Routes --> GOOGLE
  BB --> R
```

**Key design points**

- **PostgreSQL is the source of truth.** Redis holds only jobs and counters. If Redis loses every job, startup recovery rebuilds them from rows that are still pending. The process is event-driven and runs no cron.
- **Transactional outbox.** The campaign, its emails and an outbox event are written in one transaction. The API publishes jobs straight away (fast path). If that fails, the worker's relayer, woken by `pg_notify`, at startup and on Redis reconnect, publishes them later. Rows are claimed with `FOR UPDATE SKIP LOCKED`, so several relayers are safe.
- **Deterministic job ids** (`email-<uuid>`) make re-publishing idempotent: a job can be enqueued many times but exists once.
- **Exactly-once claiming, at-most-once ambiguity.** A worker claims a row (`SCHEDULED → PROCESSING`) under a row lock. It records an attempt as `SUBMITTING` before the SMTP DATA phase starts. If the connection dies after DATA began and no reply arrived, the email becomes **`DELIVERY_UNKNOWN`** and is never re-sent automatically. SMTP itself cannot guarantee exactly-once, so the system **does not claim exactly-once delivery**: it guarantees no automatic duplicate sends, and surfaces the ambiguous case.
- **Distributed rate limiting** (Redis Lua, using Redis server time) reserves a send slot that respects both `MIN_SEND_DELAY_MS` per sender and the per-sender hourly cap, in fixed UTC-aligned windows. Emails that don't fit are **moved to the next window**, marked `RATE_LIMITED` and never dropped. A throttle delay is not counted as a failed attempt.
- **Elasticsearch** is a read model, updated through a queue with external versioning. A lost update is repaired by re-syncing rows where `version > indexedVersion`. Every query is filtered by `userId`.

## Quick start

Prerequisites: Node 22 (≥ 20.11), npm, Docker Desktop.

```bash
# 1. install dependencies and create backend/.env with generated secrets
npm run setup

# 2. start PostgreSQL (host port 5433), Redis and Elasticsearch
npm run infra:up

# 3. create an Ethereal test SMTP account and store it in backend/.env (optional, see below)
npm --prefix backend run ethereal:create -- --write

# 4. apply database migrations
npm run db:migrate

# 5. run the three processes (three terminals)
npm run dev:api       # http://localhost:4000
npm run dev:worker
npm run dev:web       # http://localhost:5173  (proxies /api and /admin to :4000)
```

Fill `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `backend/.env` before signing in (see below).

**Everything in Docker** (API, worker, migration job, nginx-served frontend):

```bash
npm run app:up        # http://localhost:5173 ; API on :4000
npm run app:down
```

The `migrate` service runs `prisma migrate deploy` before the API and worker start. Data lives in the named volumes `pgdata`, `redisdata` (AOF + RDB) and `esdata`.

## Configuration

All configuration is environment variables, validated with Zod at startup. The process refuses to start on invalid values. The complete annotated list is in [`backend/.env.example`](backend/.env.example). The most important ones:

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgresql://…@localhost:5433/reachinbox` | PostgreSQL |
| `REDIS_URL` | `redis://localhost:6379` | Redis (`maxmemory-policy noeviction` in compose) |
| `ELASTICSEARCH_URL` | `http://localhost:9200` | Elasticsearch |
| `SESSION_SECRET`, `ENCRYPTION_KEY` | — (required) | Generated by `node scripts/generate-secrets.mjs --write` |
| `WORKER_CONCURRENCY` | `5` | Parallel jobs per worker process |
| `MIN_SEND_DELAY_MS` | `2000` | Minimum gap between two sends from the same sender, enforced across all workers |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | `200` | Server-wide cap. Campaign and sender limits can only be lower |
| `RATE_LIMIT_WINDOW_MS` | `3600000` | Window size, aligned to the epoch (UTC hours). Shorten for demos |
| `MAX_SEND_ATTEMPTS` | `5` | Transient-failure retries, with exponential back-off |
| `PROCESSING_STALE_MS` | `120000` | After this long, a crashed worker's claim is recovered |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` | Ethereal | Optional "server default" sender |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | — | Google sign-in |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_REDIRECT_URI` | — | Slack connect |
| `ADMIN_EMAILS` | empty | Comma-separated Google emails allowed to open `/admin/queues` |

`.env` files are git-ignored. Only `.env.example` files are committed.

## Google, Slack and Ethereal setup

### Google OAuth 2.0 (required for login)

1. Google Cloud Console → *APIs & Services* → *Credentials* → **Create OAuth client ID** → *Web application*.
2. Authorised JavaScript origin: `http://localhost:5173`.
   Authorised redirect URI: `http://localhost:4000/api/auth/google/callback`.
3. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `backend/.env`.
4. While the consent screen is in *Testing* mode, add your Google account as a test user.

The flow uses PKCE, `state` and `nonce`. The ID token is verified with `google-auth-library`, and only verified email addresses are accepted. On success the server creates an opaque server-side session (HttpOnly, SameSite=Lax cookie) and redirects to the dashboard. The header then shows the Google name, email and avatar.

### Slack OAuth 2.0 (rate-limit alerts)

Slack requires an **HTTPS** redirect URL, so expose the API through a tunnel, for example `cloudflared tunnel --url http://localhost:4000` or `ngrok http 4000`.

1. https://api.slack.com/apps → **Create New App** → *From scratch*.
2. *OAuth & Permissions* → add redirect URL `https://<tunnel-host>/api/integrations/slack/callback` and bot scope **`incoming-webhook`**.
3. *Basic Information* → copy the client ID and secret into `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`. Set `SLACK_REDIRECT_URI` to the same HTTPS callback URL.
4. In the dashboard open **Senders & Slack → Connect Slack**, then pick a channel. **Send test** posts a message. **Disconnect** revokes the token. **Reconnect** replaces the connection.

OAuth `state` is stored in Redis, single-use and bound to the user. This is why the callback works through a tunnel on a different host from the session cookie. The webhook URL and token are stored AES-256-GCM encrypted. A revoked app is detected (`invalid_token`, `account_inactive`) and shown as *Access revoked*.

### Ethereal SMTP

Ethereal (https://ethereal.email) is a fake SMTP service that accepts mail and never delivers it. Each sent email gets a preview URL, shown in the *Sent* list.

- `npm --prefix backend run ethereal:create -- --write` creates an account and stores it as the server default sender.
- In the UI, **Add sender → New Ethereal inbox** creates a separate Ethereal account per sender, which is useful for showing per-sender limits. SMTP passwords are encrypted at rest and never returned by the API.

## How scheduling works

1. **Compose.** The browser parses the CSV or TXT file (email column detection, validation, de-duplication) for instant feedback. The server re-validates everything. The local start time is converted to UTC. The request carries an `Idempotency-Key`, and the UI reuses it only for an identical payload, so a double click or a retry never creates two campaigns.
2. **Persist.** In one transaction the server writes the `EmailCampaign`, one `ScheduledEmail` per recipient (status `SCHEDULED`, with a planned time `startAt + i × delay`), and a `TransactionalOutbox` row.
3. **Publish.** Delayed BullMQ jobs `email-<id>` are created through the outbox, as described above.
4. **Send.** When a job becomes due, the worker:
   1. reserves a slot from the Redis limiter. If the slot is later, it re-delays the job (`RATE_LIMITED` if it was moved to a later window), and the first time a full window is hit in the current window, it writes a rate-limit notification to the outbox, which the Slack worker sends;
   2. claims the row in PostgreSQL;
   3. records an attempt and submits over SMTP;
   4. classifies the outcome:

| SMTP outcome | Result |
|---|---|
| `250` accepted | `SENT` (with Ethereal preview URL) |
| `5xx`, auth or envelope error | `FAILED`, no retry |
| `4xx`, connection error before DATA | `RETRYING` with back-off, up to `MAX_SEND_ATTEMPTS`, then `FAILED` |
| connection lost **after DATA started**, no reply | `DELIVERY_UNKNOWN`, never automatically re-sent |

**Restart recovery.** When a worker starts, it re-enqueues pending rows (idempotent, thanks to deterministic job ids) and relays unpublished outbox rows. A `PROCESSING` row whose claim is older than `PROCESSING_STALE_MS` is re-taken if no SMTP submission had started. Otherwise it becomes `DELIVERY_UNKNOWN`. No cron or polling loop is involved.

## API

The full OpenAPI 3.1 spec is in [`backend/docs/openapi.yaml`](backend/docs/openapi.yaml) and is served at `GET /api/openapi.yaml`.

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /api/health`, `GET /api/ready` | – | Liveness, and readiness (PostgreSQL, Redis, Elasticsearch) |
| `GET /api/config` | – | Public client config: limits, which integrations are configured |
| `GET /api/auth/google` → `/callback` | – | Google OAuth |
| `GET /api/auth/me`, `POST /api/auth/logout` | session | Current user and CSRF token; logout |
| `GET/POST /api/senders`, `PATCH/DELETE /api/senders/:id`, `POST /api/senders/:id/verify` | session | Manage SMTP senders |
| `POST /api/emails/schedule` | session + `Idempotency-Key` | Schedule a campaign |
| `GET /api/emails/scheduled`, `GET /api/emails/sent` | session | Paginated lists, optional `status` |
| `GET /api/emails/search?q=` | session | Elasticsearch full-text search, scoped to the user |
| `GET /api/emails/stats`, `GET /api/emails/:id` | session | Counts; detail with attempts |
| `GET /api/integrations/slack/connect` → `/callback`, `GET …/status`, `POST …/disconnect`, `POST …/test` | session | Slack |
| `/admin/queues` | session + `ADMIN_EMAILS` | Bull Board (read-only) |

All state-changing requests need the `X-CSRF-Token` header, and an `Origin` that matches `FRONTEND_URL`.

## Testing

| Command | What it runs | Real or mocked |
|---|---|---|
| `npm --prefix backend test` | Backend unit tests | Pure functions, no I/O |
| `npm --prefix backend run test:integration` | API + worker + search + Slack integration tests | **Real** PostgreSQL, Redis, Elasticsearch and a real local SMTP server (`smtp-server`). Slack HTTP is a **test double** |
| `npm --prefix backend run test:live` | Sends real mail through **Ethereal** | Live, needs internet |
| `npm --prefix backend run load-test` | 1,000 emails, 5 senders, 3 worker processes | Real API, PostgreSQL, Redis and Elasticsearch; a local SMTP sink instead of Ethereal |
| `npm --prefix backend run restart-test` | Crashes workers and restarts the PostgreSQL, Redis and Elasticsearch containers mid-run | Real infrastructure, local SMTP sink |
| `npm --prefix frontend test` | Component and utility tests (Vitest + Testing Library) | **Mocked** `fetch` |
| `npm --prefix frontend run test:e2e` | Playwright on the production build, desktop and mobile Chromium | **Mocked** API in the browser |

The integration tests use the `reachinbox_test` database, Redis DB 1 and `test_`-prefixed queues and indexes, so they never touch development data. Infrastructure must be running (`npm run infra:up`).

## Test results

Runs executed on 2026-12-14 in this repository on Windows 11 (Docker Desktop), after the Nodemailer 10.6.7 upgrade and the rate-limit fix (see `docs/PROGRESS.md`):

| Suite | Result |
|---|---|
| Backend unit | **58 / 58 passed** |
| Backend integration (API 17, worker 18, search + Slack 13, Ethereal senders 2) | **50 / 50**: the 48 from the full run plus the 2 new Ethereal-sender tests, run together with the API tests (19 / 19). Includes regression tests for idempotent rate-limit reservations and for creating several Ethereal senders in one process |
| Live Ethereal (with Nodemailer 10.6.7) | **2 / 2 passed**: real send accepted with `250` and a preview URL; bad credentials classified as a permanent failure |
| Load test (1,000 emails, 5 senders, hourly limit 150, 3 workers × concurrency 10) | **11 / 11 checks passed**. Scheduling over HTTP: 355 ms. 750 sent exactly once and 250 moved to the next UTC hour as `RATE_LIMITED`, 0 failed, 0 duplicates. 1,000 documents in Elasticsearch. Throughput 17–43 emails/s depending on machine load (17/s while the development stack was also running) |
| Restart-recovery test | **10 / 10 checks passed** (worker crashes, delayed jobs kept, exactly-once sending, overdue emails, minimum gap). The variant that also restarts the PostgreSQL, Redis and Elasticsearch containers passed earlier the same day |
| Frontend unit and component | **44 / 44 passed** |
| Playwright e2e (mocked API) | **8 / 8 passed** (4 flows × desktop + mobile) |
| Live manual test by the owner | **Passed**: Google sign-in, Ethereal sending with multiple senders, CSV scheduling, previews, search, Slack connect + test message, and limit 2/hour with 5 recipients → 2 sent, 3 moved, automatic Slack alert |
| Typecheck and ESLint (backend + frontend) | Clean |
| Full Docker app (`npm run app:up`, rebuilt with Nodemailer 10.6.7 and all fixes) | **Running and verified**: PostgreSQL, Redis, Elasticsearch and API healthy; migrations applied; existing data, sessions and Slack connection preserved; Elasticsearch in sync with PostgreSQL; 0 errors in API and worker logs; no credentials in logs. Confirmed by the owner in the browser: login and session, preserved data, Bull Board, Slack test message, search, new Ethereal sender. **End-to-end campaign through Docker** (5 recipients, campaign limit 1/hour): 1 sent via Ethereal, 4 rate-limited and moved to the following hours (one per hour), automatic Slack alert delivered within 0.5 s. Cross-checked in PostgreSQL, Redis counters (exactly 1 per window), BullMQ (1 completed, 4 delayed, 0 failed) and worker logs |

**Not run:** Slack disconnect/reconnect through the Docker app (verified live in development mode; reconnecting needs an HTTPS tunnel), and Playwright against the real backend (the e2e suite uses a mocked API).

## Requirement mapping

| Requirement | Where | Verified by |
|---|---|---|
| Google OAuth login, profile in header | `backend/src/integrations/google`, `controllers/authController.ts`, `frontend/src/layouts/DashboardLayout.tsx` | Session/CSRF integration tests; login page tests; **verified live** with a real Google account |
| Schedule via API with delay and hourly limit | `services/scheduleService.ts`, `validators/schemas.ts` | `api.test.ts` |
| CSV/TXT upload | `frontend/src/utils/recipients.ts`, `components/RecipientUpload.tsx` | `recipients.test.ts`, `ComposePage.test.tsx`, e2e |
| PostgreSQL models and statuses | `backend/prisma/schema.prisma` | Migrations, integration tests |
| BullMQ delayed jobs, no cron | `queues/`, `workers/`, `services/outbox*.ts` | `worker.test.ts`, restart test |
| Transactional outbox | `services/outbox.ts`, `outboxRelayer.ts` | `api.test.ts` (publish failure recovered) |
| Survive restarts with no duplicates | `worker.ts` startup recovery, `repositories/emailRepository.ts` | `worker.test.ts`, `restart-recovery-test.ts` |
| Idempotency | `Idempotency-Key` handling, deterministic job ids | `api.test.ts` (replay, concurrent duplicate, key reuse) |
| `DELIVERY_UNKNOWN` | `integrations/smtp/smtpClient.ts` | `worker.test.ts` (ambiguous after DATA) |
| `WORKER_CONCURRENCY` | `worker.ts` | Load test (3 × 10) |
| `MIN_SEND_DELAY_MS` across workers | `services/rateLimiter.ts` (Lua) | `worker.test.ts` minimum-delay test |
| Hourly limit per sender, overflow to next window | `services/rateLimiter.ts` | `worker.test.ts` (incl. idempotent-reservation regression tests), load test (750 / 250), verified live |
| Slack alert on rate limit | `services/notificationService.ts`, `workers/slackProcessor.ts` | `slack.test.ts` (Slack test double); **verified live**: limit 2/hour, 5 recipients → 2 sent, 3 moved, alert posted to the Slack channel |
| Slack connect / disconnect / reconnect / status / test | `services/slackService.ts`, `pages/SettingsPage.tsx` | `slack.test.ts`; connect and test message **verified live** |
| Ethereal, multiple senders, encrypted credentials | `services/senderService.ts`, `utils/crypto.ts` | Live Ethereal test, `crypto-smtp` unit tests, API test (no credentials in responses) |
| Elasticsearch search with user isolation | `integrations/elasticsearch`, `services/searchSync.ts` | `search.test.ts` |
| Bull Board protected at `/admin/queues` | `routes/adminRoutes.ts` | `api.test.ts` (401 / 403 / 200) |
| Dashboard: Scheduled, Sent, Compose, states | `frontend/src/pages` | Component tests, e2e |
| Figma match | `frontend/src/index.css` tokens | **Not verified**: Figma returned 403 |
| Load test 1,000+ emails | `backend/scripts/load-test.ts` | Run, see results |
| Docker Compose with persistent volumes | `docker-compose.yml` | Images build; infrastructure used by all tests |

## Public demo deployment

The hosted demo is the Docker Compose stack in this repository, running on the developer's computer and published over HTTPS with [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) at a stable `*.ts.net` address. Reviewers need nothing installed. Availability depends on that computer being on and online.

```bash
# deploy/public.env (git-ignored) holds only non-secret values; secrets stay in backend/.env
cp deploy/public.env.example deploy/public.env      # set PUBLIC_URL
docker compose -f docker-compose.yml -f deploy/docker-compose.public.yml \
  --env-file deploy/public.env --profile app up -d --build
tailscale funnel --bg http://127.0.0.1:5173          # one-time; persists across reboots
```

`deploy/docker-compose.public.yml` layers on the main file (which is unchanged for local use) and:

- binds PostgreSQL, Redis, Elasticsearch, the API and nginx to `127.0.0.1` only; Funnel exposes just the nginx front door;
- sets `NODE_ENV=production`, one public origin for `FRONTEND_URL`, `API_PUBLIC_URL` and both OAuth callbacks, `TRUST_PROXY=true` and Secure cookies;
- restricts SMTP to `smtp.ethereal.email` (`SMTP_ALLOWED_HOSTS`, enforced for new and existing senders) and lowers demo limits (1,000 recipients per campaign, 2,000 pending emails per user);
- mounts `deploy/nginx.public.conf`, which forwards the visitor's real IP and HTTPS scheme and adds HSTS.

Google OAuth is published (scopes `openid email profile` only, so any Google account can sign in without app verification). Public pages: [Privacy Policy](https://reachinbox.tail8e5a0e.ts.net/privacy.html), [Terms of Service](https://reachinbox.tail8e5a0e.ts.net/terms.html).

**Verified through the public URL (via the Funnel internet ingress) on 2026-12-14:** pages and `/api/health` 200; unauthenticated API and `/admin/queues` 401; OAuth state cookie `HttpOnly; Secure; SameSite=Lax`; HSTS; Google redirect uses the public callback; scheduling two emails sent both through Ethereal; Elasticsearch search found them; Slack status ACTIVE and test message delivered; a non-Ethereal SMTP host rejected; state-changing request without CSRF token 403; logout invalidates the session. Existing data, Docker volumes and delayed BullMQ jobs were preserved (backed up beforehand to the git-ignored `backups/`).

## Security

- Opaque server-side sessions: only a SHA-256 hash of the token is stored. The cookie is HttpOnly and SameSite=Lax, and `Secure` behind HTTPS.
- CSRF: a per-session token in the `X-CSRF-Token` header, plus an `Origin` check.
- SMTP passwords and Slack tokens are encrypted with AES-256-GCM. They are never returned by the API and are redacted from logs (pino redaction).
- Every query is scoped by `userId`, including Elasticsearch. Another user's resource returns `404`.
- Helmet; strict CORS to `FRONTEND_URL`; Redis-backed rate limiting on the API, auth and schedule routes; Zod validation of every input; request size limits.
- Bull Board is read-only and restricted to `ADMIN_EMAILS`.
- No credentials in the repository. `.env` files are git-ignored, and the staged diff is scanned for secrets before each commit.
- Dependencies: the frontend has no known advisories. Nodemailer was upgraded to 10.6.7, which fixes all published Nodemailer advisories. `npm audit` still reports advisories for **Prisma 6.19.3** through its CLI configuration loader (`@prisma/config` → `effect`, `deepmerge-ts`: ReDoS and stack exhaustion when parsing crafted configuration). They affect the `prisma` CLI used for migrations, not request handling, and no user input reaches it. The fix is a major upgrade to Prisma 7, left as follow-up work.

## Known limitations

- **No exactly-once delivery.** If the connection drops after the message data was sent, the email is marked `DELIVERY_UNKNOWN` rather than risking a duplicate. A human decides whether to resend it.
- Each email holds at most one counted slot per rate-limit window: a retry after a temporary SMTP failure reuses the slot it already holds in that window. If the retry falls into a later window it is counted there. An attempt that reached the SMTP server therefore always counts towards the limit of its window.
- Send order within a campaign is approximately, not strictly, preserved when several workers run concurrently.
- A Slack alert is sent when a window that is currently open fills up. When jobs are pushed into a future window that will also be full, no separate alert is sent for that future window.
- The compose summary's "last send" time is an estimate, because other campaigns on the same sender share its capacity.
- Search results come from Elasticsearch and may lag PostgreSQL by about a second.
- UI design: see the Figma note at the top.

## Project layout

```
backend/
  prisma/            schema + migrations
  src/
    config/          env (Zod), logger, prisma, redis
    controllers/     HTTP handlers
    integrations/    smtp, elasticsearch, slack, google
    middleware/      auth, CSRF, errors, rate limits
    queues/          BullMQ queues
    repositories/    email claiming / attempts
    routes/          API + Bull Board
    services/        scheduling, outbox, rate limiter, senders, slack, search sync
    workers/         email + slack processors
    server.ts        API entry      worker.ts   worker entry
  scripts/           ethereal account, load test, restart test
  tests/             unit, integration, live
  docs/openapi.yaml
frontend/
  src/
    components/      EmailTable, RecipientUpload, modals, ui/ (Button, Field, Modal, Toast, …)
    hooks/           TanStack Query hooks
    layouts/         DashboardLayout
    pages/           Login, Scheduled/Sent, Compose, Settings
    services/        API client (CSRF, errors) + endpoints
    utils/           recipients, datetime, status
  e2e/               Playwright tests + mocked API
samples/             example recipient files (CSV, TXT, 1,000 rows, with errors)
scripts/             secret generation, Postgres init
docs/                demo script, progress notes
```
