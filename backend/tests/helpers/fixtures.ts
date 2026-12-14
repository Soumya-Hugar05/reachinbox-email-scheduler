import { randomUUID } from 'node:crypto';
import { Worker, type Job } from 'bullmq';
import type { User } from '@prisma/client';
import { env } from '../../src/config/env.js';
import { prisma } from '../../src/config/prisma.js';
import { createRedis, sharedRedis } from '../../src/config/redis.js';
import { EMAIL_INDEX, esClient } from '../../src/integrations/elasticsearch/emailIndex.js';
import { allQueues, QUEUE_NAMES, type EmailJobData } from '../../src/queues/index.js';
import { RateLimiter } from '../../src/services/rateLimiter.js';
import { createSession, SESSION_COOKIE } from '../../src/services/sessionService.js';
import { encrypt } from '../../src/utils/crypto.js';
import { createEmailProcessor, type EmailProcessorDeps } from '../../src/workers/emailProcessor.js';

export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE "email_attempts", "scheduled_emails", "email_campaigns", "rate_limit_notifications",
             "slack_connections", "senders", "sessions", "users", "transactional_outbox" CASCADE`);
}

export async function resetRedis(): Promise<void> {
  for (const q of allQueues()) await q.obliterate({ force: true });
  const keys = await sharedRedis().keys(`${env.QUEUE_PREFIX}:*`);
  if (keys.length) await sharedRedis().del(...keys);
}

export async function resetSearch(): Promise<void> {
  await esClient().indices.delete({ index: EMAIL_INDEX }, { ignore: [404] });
}

export async function resetAll(): Promise<void> {
  await Promise.all([resetDatabase(), resetRedis()]);
}

export async function createUser(overrides: Partial<User> = {}): Promise<User> {
  const id = randomUUID().slice(0, 8);
  return prisma.user.create({
    data: {
      googleId: `google-${id}`,
      email: `user-${id}@example.com`,
      name: `Test User ${id}`,
      ...overrides,
    },
  });
}

/** Real server-side session for a user, as the Google callback would create. */
export async function sessionFor(userId: string): Promise<{ cookie: string; csrf: string }> {
  const { token, session } = await createSession(userId, {});
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf: session.csrfToken };
}

export async function createTestSender(
  userId: string,
  smtpPort: number,
  overrides: { hourlyLimit?: number | null; email?: string } = {},
) {
  return prisma.sender.create({
    data: {
      userId,
      name: 'Test Sender',
      email: overrides.email ?? `sender-${randomUUID().slice(0, 8)}@example.com`,
      smtpHost: '127.0.0.1',
      smtpPort,
      smtpSecure: false,
      smtpUser: 'test-user',
      smtpPassEnc: encrypt('test-pass'),
      hourlyLimit: overrides.hourlyLimit ?? null,
      verifiedAt: new Date(),
    },
  });
}

/** Starts a real BullMQ worker running the production processor. */
export function startEmailWorker(
  opts: {
    concurrency?: number;
    windowMs?: number;
    config?: EmailProcessorDeps['config'];
    workerId?: string;
    sendMail?: EmailProcessorDeps['sendMail'];
  } = {},
): Worker<EmailJobData> {
  const workerId = opts.workerId ?? `test-worker-${randomUUID().slice(0, 6)}`;
  const rateLimiter = new RateLimiter(sharedRedis(), opts.windowMs ?? env.RATE_LIMIT_WINDOW_MS);
  return new Worker<EmailJobData>(
    QUEUE_NAMES.email,
    createEmailProcessor({ workerId, rateLimiter, config: opts.config, sendMail: opts.sendMail }),
    {
      prefix: env.QUEUE_PREFIX,
      connection: createRedis(workerId),
      concurrency: opts.concurrency ?? 5,
      lockDuration: 30_000,
    },
  );
}

export async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (v: T) => boolean,
  { timeoutMs = 30_000, intervalMs = 100 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T = await fn();
  while (!predicate(last)) {
    if (Date.now() > deadline)
      throw new Error(`waitFor timed out; last value: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, intervalMs));
    last = await fn();
  }
  return last;
}

export async function statusCounts(where: object = {}): Promise<Record<string, number>> {
  const groups = await prisma.scheduledEmail.groupBy({
    by: ['status'],
    where,
    _count: { _all: true },
  });
  return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
}

export type { Job };
