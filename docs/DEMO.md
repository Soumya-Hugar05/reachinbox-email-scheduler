# Five-minute demo script

**Before recording**
- Infrastructure is up (`npm run infra:up`). API, worker and web are running (see the README quick start).
- `backend/.env` has Google credentials, `ADMIN_EMAILS=<your Google email>` and, for the Slack part, Slack credentials behind an HTTPS tunnel.
- For a visible rate-limit effect within the demo, set `RATE_LIMIT_WINDOW_MS=120000` (2-minute windows) and `MIN_SEND_DELAY_MS=1000`, then restart the API and worker.
- Have `samples/recipients.csv` and `samples/recipients-with-errors.csv` ready.

| Time | Show | Say |
|---|---|---|
| 0:00 – 0:30 | Login page → **Continue with Google** → dashboard | Real Google OAuth with PKCE, state and nonce. Server-side session in an HttpOnly cookie. The header shows the Google name, email and avatar. |
| 0:30 – 1:00 | **Senders & Slack** → *Add sender → New Ethereal inbox*, twice → **Connect Slack** → **Send test** | Each sender is its own Ethereal account, with an encrypted SMTP password that is never returned. Slack uses OAuth with an incoming webhook. |
| 1:00 – 2:00 | **Compose** → upload `recipients-with-errors.csv` (shows valid, invalid and duplicate counts) → replace with `recipients.csv` → subject and body → *In 5 minutes*, or a time a minute ahead → hourly limit **3** → summary → **Schedule** | The CSV is parsed in the browser and re-validated on the server. The time is converted from local to UTC. An idempotency key prevents double submission. The campaign, its emails and an outbox event are written in one transaction. |
| 2:00 – 2:45 | **Scheduled** list → status badges change from *Scheduled* to *Sending* to *Sent* and *Rate limited* | Jobs are delayed BullMQ jobs, not cron. Three emails fit in the window. The other two are moved to the next window (*Rate limited*, next-window time shown) and never dropped. |
| 2:45 – 3:15 | Slack channel → rate-limit alert | A limit hit writes a notification to the outbox. The Slack worker delivers it with retries, at most once per sender and window. |
| 3:15 – 3:45 | **Sent** → **Preview** link → Ethereal message; open a row → SMTP attempt `250` | Each send records its SMTP attempt. The status model includes `DELIVERY_UNKNOWN` for the case where the connection dropped after DATA. Those emails are never auto-resent. |
| 3:45 – 4:15 | Search box: type a recipient or subject word | Elasticsearch full-text search with highlights, always filtered to the signed-in user. |
| 4:15 – 4:45 | Terminal: stop the worker (Ctrl+C) during a run → restart it → emails continue; open `/admin/queues` | Restart recovery rebuilds jobs from PostgreSQL. Deterministic job ids and row claiming prevent duplicates. Bull Board is admin-only and read-only. |
| 4:45 – 5:00 | Terminal: `load-test-report.json` summary, or the README test results | 1,000-email load test: 750 sent exactly once, 250 moved to the next window, 0 failed. |

**Fallbacks:** if Slack is not configured, show the *not configured* message and the Slack integration tests. If Google is not configured, the login page says so explicitly.
