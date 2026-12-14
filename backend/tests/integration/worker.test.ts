import type { Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/config/prisma.js';
import { sharedRedis } from '../../src/config/redis.js';
import { emailJobId, emailQueue } from '../../src/queues/index.js';
import { RateLimiter } from '../../src/services/rateLimiter.js';
import { scheduleCampaign } from '../../src/services/scheduleService.js';
import { reconcileEmailJobs } from '../../src/services/reconciliation.js';
import {
  createTestSender,
  createUser,
  resetAll,
  startEmailWorker,
  statusCounts,
  waitFor,
} from '../helpers/fixtures.js';
import { TestSmtpServer } from '../helpers/smtpServer.js';

const smtp = new TestSmtpServer();
let workers: Worker[] = [];

async function setup(opts: {
  recipients: number;
  delayMs?: number;
  hourlyLimit?: number;
  startInMs?: number;
  senderLimit?: number | null;
}) {
  const user = await createUser();
  const sender = await createTestSender(user.id, smtp.port, {
    hourlyLimit: opts.senderLimit ?? null,
  });
  const recipients = Array.from({ length: opts.recipients }, (_, i) => `rcpt${i}@example.com`);
  const result = await scheduleCampaign(
    user.id,
    {
      senderId: sender.id,
      subject: 'Worker test',
      body: 'Body',
      recipients,
      startAt: new Date(Date.now() + (opts.startInMs ?? 0)).toISOString(),
      delayMs: opts.delayMs ?? 0,
      hourlyLimit: opts.hourlyLimit ?? 200,
    },
    `worker-test-${Math.random().toString(36).slice(2)}`,
  );
  return { user, sender, campaignId: result.campaign.id, recipients };
}

beforeAll(async () => {
  await smtp.start();
});
afterAll(async () => {
  await smtp.stop();
  await resetAll();
});
beforeEach(async () => {
  await resetAll();
  smtp.reset();
});
afterEach(async () => {
  await Promise.all(workers.map((w) => w.close(true)));
  workers = [];
});

describe('email worker', () => {
  it('sends due emails over SMTP and records SENT only after acceptance', async () => {
    const { recipients } = await setup({ recipients: 3 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));

    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 3,
    );
    expect(smtp.recipients().sort()).toEqual([...recipients].sort());

    const emails = await prisma.scheduledEmail.findMany({ include: { attempts: true } });
    for (const e of emails) {
      expect(e.sentAt).not.toBeNull();
      expect(e.smtpMessageId).toBe(`<${e.id}@reachinbox.scheduler>`);
      expect(e.attemptCount).toBe(1);
      expect(e.attempts).toHaveLength(1);
      expect(e.attempts[0]!.status).toBe('ACCEPTED');
      expect(e.lockedBy).toBeNull();
    }
  });

  it('multiple workers with concurrency never send an email twice, even with duplicate jobs', async () => {
    const { campaignId } = await setup({ recipients: 40, startInMs: 1500 });
    // Simulate duplicate delivery: extra jobs with different IDs for the same emails.
    const emails = await prisma.scheduledEmail.findMany({ where: { campaignId } });
    await emailQueue().addBulk(
      emails.map((e) => ({
        name: 'send',
        data: { emailId: e.id },
        opts: { jobId: `dup-${e.id}`, delay: 1500 },
      })),
    );
    workers.push(
      startEmailWorker({ concurrency: 5, config: { minSendDelayMs: 0 } }),
      startEmailWorker({ concurrency: 5, config: { minSendDelayMs: 0 } }),
      startEmailWorker({ concurrency: 5, config: { minSendDelayMs: 0 } }),
    );

    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 40,
      { timeoutMs: 45_000 },
    );
    await new Promise((r) => setTimeout(r, 500));
    const recipients = smtp.recipients();
    expect(recipients).toHaveLength(40);
    expect(new Set(recipients).size).toBe(40);
    expect(await prisma.emailAttempt.count()).toBe(40);
  });

  it('enforces the minimum delay between sends across workers (Redis-coordinated)', async () => {
    await setup({ recipients: 4, delayMs: 0 });
    const cfg = { minSendDelayMs: 800 };
    workers.push(
      startEmailWorker({ concurrency: 5, config: cfg }),
      startEmailWorker({ concurrency: 5, config: cfg }),
    );
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 4,
      { timeoutMs: 20_000 },
    );
    const times = smtp.received.map((m) => m.at).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      // SMTP receive time trails the Redis commit by the network round trip; allow small jitter.
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(700);
    }
    // Throttling is not a failed attempt.
    const attempts = await prisma.scheduledEmail.findMany({ select: { attemptCount: true } });
    expect(attempts.every((a) => a.attemptCount === 1)).toBe(true);
  });

  it('hourly limit: sends only the allowed number, delays the rest, never fails them', async () => {
    const windowMs = 3_600_000;
    const { sender, user } = await setup({ recipients: 5, hourlyLimit: 2 });
    workers.push(startEmailWorker({ windowMs, config: { minSendDelayMs: 0 } }));

    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 2 && c.RATE_LIMITED === 3,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(await statusCounts()).toEqual({ SENT: 2, RATE_LIMITED: 3 });
    expect(smtp.received).toHaveLength(2);

    const nextWindowStart = (Math.floor(Date.now() / windowMs) + 1) * windowMs;
    const limited = await prisma.scheduledEmail.findMany({
      where: { status: 'RATE_LIMITED' },
      orderBy: { sequence: 'asc' },
    });
    // The next eligible times are real reserved slots in the next UTC hour.
    expect(limited[0]!.nextEligibleAt.getTime()).toBe(nextWindowStart);
    expect(limited.every((e) => e.nextEligibleAt.getTime() >= nextWindowStart)).toBe(true);
    expect(limited.every((e) => e.attemptCount === 0 && e.failureReason === null)).toBe(true);

    // Jobs are delayed (not failed) until the next window.
    for (const e of limited)
      expect(await emailQueue().getJobState(emailJobId(e.id))).toBe('delayed');
    expect(await emailQueue().getFailedCount()).toBe(0);

    // Exactly one notification for this sender and window.
    const notes = await prisma.rateLimitNotification.findMany();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      senderId: sender.id,
      userId: user.id,
      hourlyLimit: 2,
      limitScope: 'CAMPAIGN',
    });
    expect(notes[0]!.windowStart.getTime()).toBe(nextWindowStart - windowMs);
  });

  it('rate-limited emails resume automatically in the next (shortened) window', async () => {
    const windowMs = 4000;
    // Start right after a window boundary so the test is deterministic.
    const msIntoWindow = Date.now() % windowMs;
    if (msIntoWindow > 500) await new Promise((r) => setTimeout(r, windowMs - msIntoWindow + 50));
    await setup({ recipients: 5, hourlyLimit: 2 });
    workers.push(startEmailWorker({ windowMs, config: { minSendDelayMs: 0 } }));

    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 2 && c.RATE_LIMITED === 3,
    );
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 4,
      { timeoutMs: 15_000 },
    );
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 5,
      { timeoutMs: 15_000 },
    );
    // Each window got at most 2 sends.
    const byWindow = new Map<number, number>();
    for (const m of smtp.received)
      byWindow.set(
        Math.floor(m.at / windowMs),
        (byWindow.get(Math.floor(m.at / windowMs)) ?? 0) + 1,
      );
    expect(Math.max(...byWindow.values())).toBeLessThanOrEqual(2);
  });

  it('sender-level limit is shared by all campaigns of that sender', async () => {
    const user = await createUser();
    const sender = await createTestSender(user.id, smtp.port, { hourlyLimit: 3 });
    for (const n of [0, 1]) {
      await scheduleCampaign(
        user.id,
        {
          senderId: sender.id,
          subject: `C${n}`,
          body: 'x',
          recipients: [`c${n}a@example.com`, `c${n}b@example.com`, `c${n}c@example.com`],
          startAt: new Date().toISOString(),
          delayMs: 0,
          hourlyLimit: 100,
        },
        `sender-limit-${n}-${Date.now()}`,
      );
    }
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 3 && c.RATE_LIMITED === 3,
    );
    const note = await prisma.rateLimitNotification.findFirstOrThrow();
    expect(note.limitScope).toBe('SENDER');
    expect(note.hourlyLimit).toBe(3);
  });

  it('transient SMTP failure is retried with back-off, then succeeds', async () => {
    smtp.queue = ['transient'];
    await setup({ recipients: 1 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0, retryBaseMs: 300 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 1,
      { timeoutMs: 15_000 },
    );
    const email = await prisma.scheduledEmail.findFirstOrThrow({
      include: { attempts: { orderBy: { attemptNumber: 'asc' } } },
    });
    expect(email.attemptCount).toBe(2);
    expect(email.attempts.map((a) => a.status)).toEqual(['FAILED', 'ACCEPTED']);
    expect(email.failureReason).toBeNull();
  });

  it('a retried email reuses its own slot: limit stays exact and nobody is pushed out', async () => {
    // Regression: the retry after a transient failure used to reserve (and
    // count) a second slot, so one fewer email fit into the hour.
    smtp.queue = ['transient'];
    await setup({ recipients: 3, hourlyLimit: 2 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0, retryBaseMs: 300 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 2 && c.RATE_LIMITED === 1,
      { timeoutMs: 15_000 },
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(await statusCounts()).toEqual({ SENT: 2, RATE_LIMITED: 1 });
    const retried = await prisma.scheduledEmail.findFirstOrThrow({ where: { attemptCount: 2 } });
    expect(retried.status).toBe('SENT');
    const limited = await prisma.scheduledEmail.findFirstOrThrow({ where: { status: 'RATE_LIMITED' } });
    expect(limited.attemptCount).toBe(0);
    expect(limited.failureReason).toBeNull();
  });

  it('transient failures stop after MAX attempts (bounded retries)', async () => {
    smtp.behaviour = 'transient';
    await setup({ recipients: 1 });
    workers.push(
      startEmailWorker({ config: { minSendDelayMs: 0, retryBaseMs: 100, maxAttempts: 3 } }),
    );
    await waitFor(
      () => statusCounts(),
      (c) => c.FAILED === 1,
      { timeoutMs: 15_000 },
    );
    const email = await prisma.scheduledEmail.findFirstOrThrow();
    expect(email.attemptCount).toBe(3);
    expect(email.failureReason).toContain('Gave up after 3 attempts');
  });

  it('permanent SMTP failure (5xx) fails immediately without retry', async () => {
    smtp.behaviour = 'permanent';
    await setup({ recipients: 1 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.FAILED === 1,
    );
    const email = await prisma.scheduledEmail.findFirstOrThrow({ include: { attempts: true } });
    expect(email.attemptCount).toBe(1);
    expect(email.failureReason).toContain('Mailbox unavailable');
  });

  it('ambiguous failure after DATA becomes DELIVERY_UNKNOWN and is not resent', async () => {
    smtp.behaviour = 'drop-after-data';
    await setup({ recipients: 1 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0, retryBaseMs: 100 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.DELIVERY_UNKNOWN === 1,
      { timeoutMs: 15_000 },
    );
    await new Promise((r) => setTimeout(r, 1000));
    expect(smtp.received).toHaveLength(1);
    const email = await prisma.scheduledEmail.findFirstOrThrow({ include: { attempts: true } });
    expect(email.attempts[0]!.status).toBe('UNKNOWN');
    expect(email.failureReason).toContain('could not be confirmed');
  });

  it('crash recovery: a stale PROCESSING row with a SUBMITTING attempt becomes DELIVERY_UNKNOWN', async () => {
    await setup({ recipients: 1, startInMs: 60_000 });
    const email = await prisma.scheduledEmail.findFirstOrThrow();
    // Simulate a worker that died after starting SMTP submission.
    await prisma.scheduledEmail.update({
      where: { id: email.id },
      data: {
        status: 'PROCESSING',
        lockedBy: 'dead-worker',
        lockedAt: new Date(Date.now() - 60_000),
        attemptCount: 1,
      },
    });
    await prisma.emailAttempt.create({
      data: { emailId: email.id, attemptNumber: 1, status: 'SUBMITTING', workerId: 'dead-worker' },
    });
    await (await emailQueue().getJob(emailJobId(email.id)))!.changeDelay(0);

    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.DELIVERY_UNKNOWN === 1,
    );
    expect(smtp.received).toHaveLength(0);
  });

  it('crash recovery: a stale PROCESSING row with no submission is safely retaken and sent once', async () => {
    await setup({ recipients: 1, startInMs: 60_000 });
    const email = await prisma.scheduledEmail.findFirstOrThrow();
    await prisma.scheduledEmail.update({
      where: { id: email.id },
      data: {
        status: 'PROCESSING',
        lockedBy: 'dead-worker',
        lockedAt: new Date(Date.now() - 60_000),
      },
    });
    await (await emailQueue().getJob(emailJobId(email.id)))!.changeDelay(0);
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 1,
    );
    expect(smtp.received).toHaveLength(1);
  });

  it('completed emails are never resent, even if their job is re-added', async () => {
    await setup({ recipients: 2 });
    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 2,
    );
    const emails = await prisma.scheduledEmail.findMany();
    await emailQueue().addBulk(
      emails.map((e) => ({
        name: 'send',
        data: { emailId: e.id },
        opts: { jobId: `again-${e.id}` },
      })),
    );
    await waitFor(
      () => emailQueue().getCompletedCount(),
      (n) => n >= 4,
    );
    expect(smtp.received).toHaveLength(2);
  });

  it('restart: closing and starting workers keeps delayed jobs and sends each email once', async () => {
    await setup({ recipients: 6, startInMs: 2500 });
    const w1 = startEmailWorker({ config: { minSendDelayMs: 0 } });
    await new Promise((r) => setTimeout(r, 500));
    await w1.close(); // graceful shutdown before anything is due
    expect(await emailQueue().getDelayedCount()).toBe(6);
    expect(await statusCounts()).toEqual({ SCHEDULED: 6 });

    // Reconciliation finds every job present and re-adds nothing.
    const report = await reconcileEmailJobs();
    expect(report).toMatchObject({ checked: 6, present: 6, readded: 0 });

    workers.push(startEmailWorker({ config: { minSendDelayMs: 0 } }));
    await waitFor(
      () => statusCounts(),
      (c) => c.SENT === 6,
      { timeoutMs: 20_000 },
    );
    expect(new Set(smtp.recipients()).size).toBe(6);
    expect(smtp.recipients()).toHaveLength(6);
  });

  it('reconciliation re-creates only missing jobs for pending emails', async () => {
    await setup({ recipients: 3, startInMs: 600_000 });
    const [a, b, c] = await prisma.scheduledEmail.findMany({ orderBy: { sequence: 'asc' } });
    await prisma.scheduledEmail.update({
      where: { id: c!.id },
      data: { status: 'SENT', sentAt: new Date() },
    });
    await (await emailQueue().getJob(emailJobId(a!.id)))!.remove();
    await (await emailQueue().getJob(emailJobId(c!.id)))!.remove();

    const report = await reconcileEmailJobs();
    expect(report).toMatchObject({ checked: 2, present: 1, readded: 1 });
    expect(await emailQueue().getJobState(emailJobId(a!.id))).toBe('delayed');
    expect(await emailQueue().getJobState(emailJobId(b!.id))).toBe('delayed');
    expect(await emailQueue().getJobState(emailJobId(c!.id))).toBe('unknown');
  });
});

describe('rate limiter (Lua, Redis-atomic)', () => {
  it('reservations are idempotent per email: re-running a job never counts twice', async () => {
    const limiter = new RateLimiter(sharedRedis(), 3_600_000);
    const scope = {
      senderId: 'idem-sender',
      campaignId: 'idem-campaign',
      senderGapMs: 0,
      campaignGapMs: 0,
      senderLimit: 2,
      campaignLimit: 2,
    };
    const first = await Promise.all(Array.from({ length: 5 }, () => limiter.reserve(scope, 0, 'email-a')));
    expect(new Set(first.map((r) => r.slot)).size).toBe(1);
    expect(await limiter.usage('idem-sender', first[0]!.now)).toBe(1);
    // A second email still fits; a third is moved to the next window.
    const b = await limiter.reserve(scope, 0, 'email-b');
    const c = await limiter.reserve(scope, 0, 'email-c');
    expect(Math.floor(b.slot! / 3_600_000)).toBe(Math.floor(b.now / 3_600_000));
    expect(Math.floor(c.slot! / 3_600_000)).toBe(Math.floor(c.now / 3_600_000) + 1);
    expect(c.limited?.scope).toBe('SENDER');
    // Re-running the moved email returns the same next-window slot, still flagged.
    const c2 = await limiter.reserve(scope, 0, 'email-c');
    expect(c2.slot).toBe(c.slot);
    expect(c2.limited?.scope).toBe('SENDER');
    expect(await limiter.usage('idem-sender', c.slot!)).toBe(1);
  });

  it('concurrent reservations never exceed the limit and are spaced by the gap', async () => {
    const limiter = new RateLimiter(sharedRedis(), 3_600_000);
    const scope = {
      senderId: 'rl-sender',
      campaignId: 'rl-campaign',
      senderGapMs: 1000,
      campaignGapMs: 1000,
      senderLimit: 10,
      campaignLimit: 10,
    };
    const results = await Promise.all(Array.from({ length: 25 }, () => limiter.reserve(scope)));
    const slots = results.map((r) => r.slot!).sort((x, y) => x - y);
    expect(new Set(slots).size).toBe(25);
    for (let i = 1; i < slots.length; i++)
      expect(slots[i]! - slots[i - 1]!).toBeGreaterThanOrEqual(1000);
    const perWindow = new Map<number, number>();
    for (const s of slots)
      perWindow.set(Math.floor(s / 3_600_000), (perWindow.get(Math.floor(s / 3_600_000)) ?? 0) + 1);
    for (const n of perWindow.values()) expect(n).toBeLessThanOrEqual(10);
    // 10 + 10 + 5 across three windows; each reservation that had to skip a full window is flagged.
    expect(perWindow.size).toBe(3);
    expect(results.filter((r) => r.limited).length).toBeGreaterThanOrEqual(2);
  });
});
