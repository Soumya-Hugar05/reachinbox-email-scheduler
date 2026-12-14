/**
 * RESTART RECOVERY TEST (process level).
 *
 *  1. Schedule future emails through the real API, then stop the API.
 *  2. Start a worker process, then hard-kill it (crash).
 *  3. Restart the Redis and PostgreSQL containers (persistent volumes).
 *  4. Verify delayed jobs and rows survived, and nothing was sent early.
 *  5. Start a new worker: every email is sent exactly once, on time, with the
 *     minimum delay respected.
 *  6. Crash it, start another worker with duplicate jobs injected: nothing is resent.
 *  7. Overdue jobs (due while no worker ran) are sent safely after restart.
 *
 *   npm run restart-test               # includes container restarts
 *   npm run restart-test -- --skip-containers
 *
 * Delivery goes to a local SMTP sink. Uses reachinbox_test and the "restarttest" prefix.
 */
import { execSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  BACKEND_DIR,
  check,
  configureEnv,
  killWorker,
  migrateTestDatabase,
  sleep,
  startWorkerProcess,
  waitUntil,
  type WorkerProcess,
} from './lib/harness.js';

const SKIP_CONTAINERS = process.argv.includes('--skip-containers');
const MIN_DELAY = 1000;
const childEnv = configureEnv('restarttest', {
  LOG_LEVEL: 'info',
  MIN_SEND_DELAY_MS: String(MIN_DELAY),
  WORKER_CONCURRENCY: '5',
});

async function main() {
  migrateTestDatabase();
  const { prisma } = await import('../src/config/prisma.js');
  const { sharedRedis, closeSharedRedis } = await import('../src/config/redis.js');
  const { emailQueue, allQueues, closeQueues } = await import('../src/queues/index.js');
  const { createApp } = await import('../src/app.js');
  const { createSession, SESSION_COOKIE } = await import('../src/services/sessionService.js');
  const { encrypt } = await import('../src/utils/crypto.js');
  const { closeEs } = await import('../src/integrations/elasticsearch/emailIndex.js');
  const { TestSmtpServer } = await import('../tests/helpers/smtpServer.js');
  const results: Array<{ name: string; pass: boolean; detail: string }> = [];

  await prisma.$executeRawUnsafe(
    `TRUNCATE "email_attempts","scheduled_emails","email_campaigns","rate_limit_notifications","slack_connections","senders","sessions","users","transactional_outbox" CASCADE`,
  );
  for (const q of allQueues()) await q.obliterate({ force: true });
  const stale = await sharedRedis().keys('restarttest:*');
  if (stale.length) await sharedRedis().del(...stale);

  const sink = new TestSmtpServer();
  await sink.start();
  const user = await prisma.user.create({
    data: { googleId: 'restart', email: 'restart@example.com', name: 'Restart Test' },
  });
  const sender = await prisma.sender.create({
    data: {
      userId: user.id,
      name: 'Restart Sender',
      email: 'restart@sender.example',
      smtpHost: '127.0.0.1',
      smtpPort: sink.port,
      smtpUser: 'test-user',
      smtpPassEnc: encrypt('test-pass'),
    },
  });
  const { token, session } = await createSession(user.id, {});

  // ---- 1. schedule via the API, then stop the API ----
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const startAt = new Date(Date.now() + (SKIP_CONTAINERS ? 20_000 : 60_000));
  const res = await fetch(`${base}/api/emails/schedule`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `${SESSION_COOKIE}=${token}`,
      'X-CSRF-Token': session.csrfToken,
      'Idempotency-Key': `restart-${Date.now()}`,
    },
    body: JSON.stringify({
      senderId: sender.id,
      subject: 'Restart recovery',
      body: 'Scheduled before the restart.',
      recipients: Array.from({ length: 8 }, (_, i) => `future${i}@recipients.example`),
      startAt: startAt.toISOString(),
      delayMs: 0,
      hourlyLimit: 200,
    }),
  });
  check(
    results,
    'Scheduled 8 future emails via API',
    res.status === 201,
    `HTTP ${res.status}, first send at ${startAt.toISOString()}`,
  );
  await new Promise<void>((r) => server.close(() => r()));
  console.log('      API stopped');

  // ---- 2. worker starts, then crashes ----
  const waitReady = (w: WorkerProcess) =>
    waitUntil(`${w.name} ready`, async () => w.output.join('').includes('worker ready'), 60_000);
  let worker = startWorkerProcess('worker-A', childEnv);
  await waitReady(worker);
  await killWorker(worker);
  console.log('      worker-A crashed (hard kill)');

  const delayedBefore = await emailQueue().getDelayedCount();
  check(
    results,
    'Delayed jobs remain after worker crash',
    delayedBefore === 8,
    `${delayedBefore} delayed jobs`,
  );

  // ---- 3. restart infrastructure containers ----
  if (!SKIP_CONTAINERS) {
    const root = join(BACKEND_DIR, '..');
    execSync('docker compose restart redis', { cwd: root, stdio: 'pipe' });
    await waitUntil(
      'redis back',
      async () =>
        (await sharedRedis()
          .ping()
          .catch(() => '')) === 'PONG',
      60_000,
      500,
    );
    const delayedAfterRedis = await emailQueue().getDelayedCount();
    check(
      results,
      'Delayed jobs survive a Redis container restart (AOF volume)',
      delayedAfterRedis === 8,
      `${delayedAfterRedis} delayed jobs`,
    );

    execSync('docker compose restart postgres', { cwd: root, stdio: 'pipe' });
    await waitUntil(
      'postgres back',
      async () => await prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
      60_000,
      500,
    );
    const rows = await prisma.scheduledEmail.count({ where: { status: 'SCHEDULED' } });
    check(
      results,
      'Email rows survive a PostgreSQL container restart',
      rows === 8,
      `${rows} SCHEDULED rows`,
    );
  }
  check(
    results,
    'Nothing sent before the scheduled time',
    sink.received.length === 0,
    `${sink.received.length} messages so far`,
  );

  // ---- 5. new worker sends everything exactly once ----
  worker = startWorkerProcess('worker-B', childEnv);
  await waitReady(worker);
  const reconcileLine =
    worker.output
      .join('')
      .split('\n')
      .find((l) => l.includes('startup reconciliation complete')) ?? '';
  check(
    results,
    'Startup reconciliation re-added nothing (jobs were intact)',
    /"readded":0/.test(reconcileLine),
    reconcileLine.match(/"checked":\d+,"present":\d+,"readded":\d+/)?.[0] ?? 'no log line',
  );
  await waitUntil(
    'all 8 sent',
    async () => (await prisma.scheduledEmail.count({ where: { status: 'SENT' } })) === 8,
    120_000,
    500,
  );
  const emails = await prisma.scheduledEmail.findMany({ orderBy: { sequence: 'asc' } });
  const early = sink.received.filter((m) => m.at < startAt.getTime() - 50).length;
  check(
    results,
    'All emails sent exactly once after restart',
    sink.recipients().length === 8 && new Set(sink.recipients()).size === 8,
    `${sink.recipients().length} delivered`,
  );
  check(results, 'No email sent before its scheduled time', early === 0, `${early} early sends`);
  const times = sink.received.map((m) => m.at).sort((a, b) => a - b);
  const minGap = Math.min(...times.slice(1).map((t, i) => t - times[i]!));
  check(
    results,
    'Minimum delay between sends respected',
    minGap >= MIN_DELAY - 100,
    `smallest gap ${minGap} ms (min ${MIN_DELAY})`,
  );
  check(
    results,
    'Exactly one SMTP attempt per email',
    emails.every((e) => e.attemptCount === 1),
    emails.map((e) => e.attemptCount).join(','),
  );

  // ---- 6. crash again; duplicate jobs must not cause resends ----
  await killWorker(worker);
  await emailQueue().addBulk(
    emails.map((e) => ({
      name: 'send',
      data: { emailId: e.id },
      opts: { jobId: `replay-${e.id}` },
    })),
  );
  worker = startWorkerProcess('worker-C', childEnv);
  await waitReady(worker);
  await sleep(5000);
  check(
    results,
    'Completed emails are not resent after restart',
    sink.recipients().length === 8,
    `${sink.recipients().length} delivered in total`,
  );

  // ---- 7. overdue jobs while no worker is running ----
  await killWorker(worker);
  const { scheduleCampaign } = await import('../src/services/scheduleService.js');
  await scheduleCampaign(
    user.id,
    {
      senderId: sender.id,
      subject: 'Overdue',
      body: 'Due while workers were down.',
      recipients: [
        'late0@recipients.example',
        'late1@recipients.example',
        'late2@recipients.example',
      ],
      startAt: new Date(Date.now() + 1000).toISOString(),
      delayMs: 0,
      hourlyLimit: 200,
    },
    `overdue-${Date.now()}`,
  );
  await sleep(5000); // all three are now overdue
  worker = startWorkerProcess('worker-D', childEnv);
  await waitReady(worker);
  await waitUntil(
    'overdue sent',
    async () => (await prisma.scheduledEmail.count({ where: { status: 'SENT' } })) === 11,
    60_000,
    250,
  );
  const late = sink.received
    .filter((m) => m.to[0]?.startsWith('late'))
    .map((m) => m.at)
    .sort((a, b) => a - b);
  const lateGap = Math.min(...late.slice(1).map((t, i) => t - late[i]!));
  check(
    results,
    'Overdue emails processed after restart with the minimum delay',
    late.length === 3 && lateGap >= MIN_DELAY - 100,
    `3 sent, smallest gap ${lateGap} ms`,
  );

  await killWorker(worker);
  await sink.stop();
  await closeQueues();
  await closeSharedRedis();
  await closeEs();
  await prisma.$disconnect();
  const failed = results.filter((r) => !r.pass).length;
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll restart-recovery checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
