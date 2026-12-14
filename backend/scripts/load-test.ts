/**
 * SIMULATED LOAD TEST — schedules 1000+ emails through the real HTTP API and
 * processes them with several real worker processes. Delivery goes to a local
 * SMTP sink (not Ethereal), so the run measures the scheduler itself without
 * sending 1000 messages to a third-party service. Real SMTP delivery is
 * covered separately by `npm run test:live`.
 *
 *   npm run load-test -- --emails 1000 --senders 5 --hourly 150 --workers 3 --concurrency 10
 *
 * Uses the isolated reachinbox_test database and the "loadtest" queue prefix.
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import {
  check,
  configureEnv,
  killWorker,
  migrateTestDatabase,
  sleep,
  startWorkerProcess,
  waitUntil,
  type WorkerProcess,
} from './lib/harness.js';

const { values: args } = parseArgs({
  options: {
    emails: { type: 'string', default: '1000' },
    senders: { type: 'string', default: '5' },
    hourly: { type: 'string', default: '150' },
    workers: { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '10' },
    'min-delay': { type: 'string', default: '0' },
  },
});
const TOTAL = Number(args.emails);
const SENDERS = Number(args.senders);
const HOURLY = Number(args.hourly);
const WORKERS = Number(args.workers);
const CONCURRENCY = Number(args.concurrency);
const MIN_DELAY = Number(args['min-delay']);
const WINDOW_MS = 3_600_000;

const childEnv = configureEnv('loadtest', {
  WORKER_CONCURRENCY: String(CONCURRENCY),
  MIN_SEND_DELAY_MS: String(MIN_DELAY),
  MAX_EMAILS_PER_HOUR_PER_SENDER: '200',
  MAX_RECIPIENTS_PER_CAMPAIGN: '100000',
});

function rssMb(pid: number): number | null {
  try {
    if (process.platform === 'win32') {
      const out = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8' });
      const kb = out.split('","')[4]?.replace(/[^\d]/g, '');
      return kb ? Math.round(Number(kb) / 1024) : null;
    }
    return Math.round(Number(execSync(`ps -o rss= -p ${pid}`, { encoding: 'utf8' }).trim()) / 1024);
  } catch {
    return null;
  }
}

async function main() {
  migrateTestDatabase();
  const { prisma } = await import('../src/config/prisma.js');
  const { sharedRedis, closeSharedRedis } = await import('../src/config/redis.js');
  const { emailQueue, allQueues, closeQueues } = await import('../src/queues/index.js');
  const { createApp } = await import('../src/app.js');
  const { createSession, SESSION_COOKIE } = await import('../src/services/sessionService.js');
  const { encrypt } = await import('../src/utils/crypto.js');
  const { EMAIL_INDEX, esClient, ensureEmailIndex, closeEs } =
    await import('../src/integrations/elasticsearch/emailIndex.js');
  const { TestSmtpServer } = await import('../tests/helpers/smtpServer.js');

  const results: Array<{ name: string; pass: boolean; detail: string }> = [];
  console.log(
    `\nSIMULATED load test: ${TOTAL} emails, ${SENDERS} senders, campaign hourly limit ${HOURLY}, ${WORKERS} worker processes x concurrency ${CONCURRENCY}, min delay ${MIN_DELAY} ms\n`,
  );

  // ---- clean slate (test database + loadtest prefix only) ----
  await prisma.$executeRawUnsafe(
    `TRUNCATE "email_attempts","scheduled_emails","email_campaigns","rate_limit_notifications","slack_connections","senders","sessions","users","transactional_outbox" CASCADE`,
  );
  for (const q of allQueues()) await q.obliterate({ force: true });
  const stale = await sharedRedis().keys('loadtest:*');
  if (stale.length) await sharedRedis().del(...stale);
  await esClient().indices.delete({ index: EMAIL_INDEX }, { ignore: [404] });
  await ensureEmailIndex();

  const sink = new TestSmtpServer();
  await sink.start();

  const user = await prisma.user.create({
    data: { googleId: 'loadtest', email: 'loadtest@example.com', name: 'Load Test' },
  });
  const senders = await Promise.all(
    Array.from({ length: SENDERS }, (_, i) =>
      prisma.sender.create({
        data: {
          userId: user.id,
          name: `Load Sender ${i}`,
          email: `sender${i}@loadtest.example`,
          smtpHost: '127.0.0.1',
          smtpPort: sink.port,
          smtpUser: 'test-user',
          smtpPassEnc: encrypt('test-pass'),
        },
      }),
    ),
  );
  const { token, session } = await createSession(user.id, {});

  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // ---- 1. schedule through the real HTTP API ----
  const heapBefore = process.memoryUsage().heapUsed;
  const perSender = Math.ceil(TOTAL / SENDERS);
  const t0 = performance.now();
  const responses = await Promise.all(
    senders.map(async (s, i) => {
      const recipients = Array.from(
        { length: Math.min(perSender, TOTAL - i * perSender) },
        (_, j) => `user${i * perSender + j}@recipients.example`,
      );
      const res = await fetch(`${base}/api/emails/schedule`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${SESSION_COOKIE}=${token}`,
          'X-CSRF-Token': session.csrfToken,
          'Idempotency-Key': `loadtest-${i}-${Date.now()}`,
        },
        body: JSON.stringify({
          senderId: s.id,
          subject: `Load test campaign ${i}`,
          body: 'Simulated load test message.',
          recipients,
          startAt: new Date().toISOString(),
          delayMs: 0,
          hourlyLimit: HOURLY,
        }),
      });
      return { status: res.status, body: (await res.json()) as { data?: { queued: boolean } } };
    }),
  );
  const scheduleMs = Math.round(performance.now() - t0);
  const scheduled = await prisma.scheduledEmail.count();
  check(
    results,
    'API accepted all campaigns',
    responses.every((r) => r.status === 201 && r.body.data?.queued),
    `${responses.length} x 201 in ${scheduleMs} ms`,
  );
  check(
    results,
    'All emails persisted in PostgreSQL',
    scheduled === TOTAL,
    `${scheduled}/${TOTAL} rows`,
  );

  const jobCount = await emailQueue().count();
  const jobIds = new Set(
    (await emailQueue().getJobs(['delayed', 'waiting', 'prioritized'], 0, TOTAL + 100)).map(
      (j) => j.id,
    ),
  );
  check(
    results,
    'One BullMQ job per email (no duplicates)',
    jobCount === TOTAL && jobIds.size === TOTAL,
    `${jobCount} jobs, ${jobIds.size} unique ids`,
  );

  // ---- 2. process with several worker processes ----
  const workers: WorkerProcess[] = Array.from({ length: WORKERS }, (_, i) =>
    startWorkerProcess(`worker-${i}`, childEnv),
  );
  const memory: Record<string, number[]> = Object.fromEntries(workers.map((w) => [w.name, []]));
  const sampler = setInterval(() => {
    for (const w of workers) {
      const mb = w.child.pid ? rssMb(w.child.pid) : null;
      if (mb) memory[w.name]!.push(mb);
    }
  }, 2000);

  const expectedSent = Math.min(TOTAL, SENDERS * Math.min(HOURLY, 200));
  const t1 = Date.now();
  await waitUntil(
    'all due emails processed',
    async () => {
      const due = await prisma.scheduledEmail.count({
        where: {
          status: { in: ['SCHEDULED', 'PROCESSING', 'RETRYING'] },
          nextEligibleAt: { lte: new Date(Date.now() + 1000) },
        },
      });
      const sent = await prisma.scheduledEmail.count({ where: { status: 'SENT' } });
      return due === 0 && sent >= expectedSent;
    },
    10 * 60_000,
    500,
  );
  const processMs = Date.now() - t1;
  await sleep(3000); // let late duplicates (if any) surface
  clearInterval(sampler);

  const groups = await prisma.scheduledEmail.groupBy({ by: ['status'], _count: { _all: true } });
  const counts = Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Record<
    string,
    number
  >;
  const sent = counts.SENT ?? 0;
  const limited = counts.RATE_LIMITED ?? 0;

  const delivered = sink.recipients();
  check(
    results,
    'Every SENT email reached SMTP exactly once',
    delivered.length === sent && new Set(delivered).size === sent,
    `${sent} SENT, ${delivered.length} delivered, ${new Set(delivered).size} unique`,
  );
  check(
    results,
    'No failures',
    (counts.FAILED ?? 0) === 0 && (counts.DELIVERY_UNKNOWN ?? 0) === 0,
    JSON.stringify(counts),
  );
  check(
    results,
    'No lost records',
    Object.values(counts).reduce((a, b) => a + b, 0) === TOTAL,
    `${TOTAL} rows across states`,
  );

  // Rate limiting: per sender, per UTC-hour window, never above the limit.
  const perWindow = new Map<string, number>();
  for (const m of sink.received) {
    const key = `${m.from}|${Math.floor(m.at / WINDOW_MS)}`;
    perWindow.set(key, (perWindow.get(key) ?? 0) + 1);
  }
  const maxPerWindow = Math.max(0, ...perWindow.values());
  check(
    results,
    'Hourly limit respected per sender',
    maxPerWindow <= HOURLY,
    `max ${maxPerWindow} sends per sender-hour (limit ${HOURLY})`,
  );
  const nextWindow = (Math.floor(Date.now() / WINDOW_MS) + 1) * WINDOW_MS;
  const badLimited = await prisma.scheduledEmail.count({
    where: { status: 'RATE_LIMITED', nextEligibleAt: { lt: new Date(nextWindow) } },
  });
  check(
    results,
    'Over-limit emails delayed to the next window, not dropped',
    limited === TOTAL - sent && badLimited === 0,
    `${limited} RATE_LIMITED, all eligible from ${new Date(nextWindow).toISOString()}`,
  );
  const delayedJobs = await emailQueue().getDelayedCount();
  const failedJobs = await emailQueue().getFailedCount();
  check(
    results,
    'Rate-limited jobs are delayed in BullMQ (not failed)',
    delayedJobs === limited && failedJobs === 0,
    `${delayedJobs} delayed, ${failedJobs} failed`,
  );

  // Elasticsearch read model converges.
  await sleep(2000);
  await esClient().indices.refresh({ index: EMAIL_INDEX });
  const esCount = (
    await esClient().count({ index: EMAIL_INDEX, query: { term: { userId: user.id } } })
  ).count;
  check(results, 'Elasticsearch indexed every email', esCount === TOTAL, `${esCount} documents`);

  const memSummary = Object.fromEntries(
    Object.entries(memory).map(([k, v]) => [
      k,
      { firstMb: v[0], lastMb: v[v.length - 1], maxMb: Math.max(...v) },
    ]),
  );
  const growthOk = Object.values(memSummary).every(
    (m) => (m.lastMb ?? 0) <= (m.firstMb ?? 0) * 1.5 + 50,
  );
  check(results, 'No uncontrolled worker memory growth', growthOk, JSON.stringify(memSummary));
  if (global.gc) global.gc();
  const heapDeltaMb = Math.round((process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024);

  const report = {
    kind: 'SIMULATED (local SMTP sink, real API/PostgreSQL/Redis/BullMQ/Elasticsearch)',
    at: new Date().toISOString(),
    params: { TOTAL, SENDERS, HOURLY, WORKERS, CONCURRENCY, MIN_DELAY },
    timings: { scheduleMs, processMs, throughputPerSec: Math.round((sent / processMs) * 1000) },
    counts,
    apiHeapDeltaMb: heapDeltaMb,
    workerMemoryMb: memSummary,
    results,
  };
  writeFileSync('load-test-report.json', JSON.stringify(report, null, 2));
  console.log(
    `\nScheduling: ${scheduleMs} ms for ${TOTAL} emails; processing: ${processMs} ms (${report.timings.throughputPerSec}/s)`,
  );
  console.log('Report written to backend/load-test-report.json');

  await Promise.all(workers.map(killWorker));
  server.close();
  await sink.stop();
  await closeQueues();
  await closeSharedRedis();
  await closeEs();
  await prisma.$disconnect();
  const failed = results.filter((r) => !r.pass).length;
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
