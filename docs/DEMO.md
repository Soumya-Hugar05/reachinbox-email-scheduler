# Demo video script (about 5 minutes)

Recorded against the full Docker app at **http://localhost:5173**.

## Before you press record (about 5 minutes of setup)

1. The Docker app is running: `docker compose --profile app ps` shows api, worker, frontend, postgres, redis and elasticsearch up.
2. **Optional, to show the alert and the next window within the video:** add `RATE_LIMIT_WINDOW_MS=120000` (2-minute windows) to `backend/.env`, then run `docker compose --profile app up -d --no-deps api worker`. **Set it back to `3600000` afterwards** and run the same command again. Without this, rate-limited emails move to the next full hour, which is fine to show but you won't see them send during the video.
3. Prepare a **fresh Ethereal sender** for the rate-limit scene (each sender alerts at most once per window): **Senders & Slack → Add sender → New Ethereal inbox**, display name `Demo sender`.
4. Open these tabs:
   - **Tab 1:** http://localhost:5173, signed out (use the log-out icon at the top right)
   - **Tab 2:** Slack → ReachInbox Testing → **#rate-limit-alerts**
   - **Tab 3:** a terminal in `D:\college\projects\OutBoxProject`
   - **Tab 4:** the GitHub repository page
5. Have `samples\recipients.csv` (5 rows) and `samples\recipients-with-errors.csv` ready.
6. Close anything showing `backend/.env`. **Never show `.env` files on screen.**

## Script

| Time | Show (exact page and action) | Say |
|---|---|---|
| **0:00–0:20** | Tab 4: GitHub repository README, scrolled to the architecture diagram | "This is ReachInbox, an email scheduler: an Express and TypeScript API, BullMQ workers on Redis, PostgreSQL as the source of truth, Elasticsearch for search, and a React dashboard. Everything runs in Docker Compose." |
| **0:20–0:50** | Tab 1: http://localhost:5173 → **Continue with Google** → choose account → dashboard | "Sign-in is real Google OAuth with PKCE, state and nonce. The server keeps an opaque session in PostgreSQL with an HttpOnly cookie and a CSRF token. The header shows my Google name, email and avatar." |
| **0:50–1:20** | Sidebar **Senders & Slack**: the senders list, then the Slack card → **Send test**; switch to Tab 2 to show the message | "Each sender is its own Ethereal SMTP account. Passwords are encrypted with AES-256-GCM and never returned by the API. Slack is connected with OAuth through an incoming webhook, stored encrypted. Here is the test message." |
| **1:20–1:50** | Sidebar **Compose** → **Choose file** → `recipients-with-errors.csv`: point at the *Valid / Invalid / Duplicates* counts → **Remove file** (X) → **Choose file** → `recipients.csv` → **Valid 5** | "The CSV is parsed in the browser for instant feedback: it detects the email column, validates and removes duplicates. The server validates everything again; the UI is never trusted." |
| **1:50–2:20** | **From:** `Demo sender` · **Subject:** `Demo campaign` · **Body:** `Hello from the ReachInbox demo.` · **Start:** about 1 minute ahead · **Hourly limit:** `2` (check the summary says *at most 2/hour*) → **Schedule** | "I'm sending 5 emails with a limit of 2 per hour. The start time is converted from my local time to UTC. The request carries an idempotency key, so a double click can't create two campaigns. The campaign, its emails and an outbox event are written in one transaction, and the jobs are delayed BullMQ jobs. There is no cron anywhere." |
| **2:20–2:40** | Tab 3: `docker compose --profile app restart worker`, then `docker compose --profile app logs worker --tail 15` and point at *startup reconciliation complete*, *readded* | "Let me restart the worker before the send time. Scheduled emails live in PostgreSQL, and on start-up the worker reconciles them with the queue. Deterministic job ids mean nothing is lost and nothing is duplicated." |
| **2:40–3:20** | Tab 1: **Scheduled** → watch statuses change (refreshes automatically) → **Sent**: 2 emails → click **Preview** on one (Ethereal opens) | "At the start time the worker reserves a slot from a Redis Lua script, which enforces the 2-second minimum gap and the hourly limit atomically across all workers. Two are sent through Ethereal; here is the delivered message." |
| **3:20–3:50** | **Scheduled**: the 3 emails marked **Rate limited**, with *next window* time → click one to open details (status explanation, campaign settings, attempts: none) → Tab 2: **Email Rate Limit Reached** | "The other three didn't fit in this hour, so they're moved to the next window, never dropped, and a throttle doesn't count as a failed attempt. Hitting the limit triggers a Slack alert, sent once per sender and window, with retries that never block sending." |
| **3:50–4:10** | Top search box: type `cara` → results with highlighting | "Search is served by Elasticsearch, kept in sync through a queue with versioning, and always filtered to the signed-in user." |
| **4:10–4:30** | Sidebar **Queue dashboard** → `/admin/queues`: the `email-send` queue, delayed jobs | "Bull Board is mounted at /admin/queues, read-only and restricted to admin accounts." |
| **4:30–5:00** | Tab 4: README *Test results* table | "Reliability is tested: 106 backend tests plus regression tests, a 1,000-email load test with three workers — 750 sent exactly once, 250 moved to the next hour, zero failures — and restart tests that crash workers and restart the databases mid-run. SMTP can't guarantee exactly-once delivery, so a connection lost after the message data is marked *delivery unknown* and never resent automatically. One note: the Figma file wasn't accessible to me, so the UI uses a clean placeholder design built on central design tokens." |

## After recording

- If you changed `RATE_LIMIT_WINDOW_MS`, set it back to `3600000` and run `docker compose --profile app up -d --no-deps api worker`.
- Upload the video (unlisted YouTube, Loom or Google Drive with link access) and keep the link for the submission.

## If something goes wrong on camera

- **No Slack alert:** the sender already hit its limit this window. Use a fresh sender.
- **Login loop:** check that `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set and the API container is healthy.
- **Slack shows "Access revoked":** reconnecting needs the HTTPS tunnel (see README, "Slack OAuth 2.0").
