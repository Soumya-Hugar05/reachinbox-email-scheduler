import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { Worker } from 'bullmq';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { prisma } from './config/prisma.js';
import { closeSharedRedis, createRedis, sharedRedis } from './config/redis.js';
import {
  closeQueues,
  QUEUE_NAMES,
  type EmailJobData,
  type SearchJobData,
  type SlackJobData,
} from './queues/index.js';
import { closeEs, ensureEmailIndex } from './integrations/elasticsearch/emailIndex.js';
import { OutboxRelayer } from './services/outboxRelayer.js';
import { RateLimiter } from './services/rateLimiter.js';
import { runStartupRecovery } from './services/reconciliation.js';
import { syncAllDirty } from './services/searchSync.js';
import { createEmailProcessor } from './workers/emailProcessor.js';
import { createSlackProcessor } from './workers/slackProcessor.js';

const workerId = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;

async function main(): Promise<void> {
  logger.info({ workerId, concurrency: env.WORKER_CONCURRENCY }, 'starting worker');

  await prisma.$connect();
  await ensureEmailIndex().catch((err: Error) =>
    // Elasticsearch being down must not stop email delivery.
    logger.warn(
      { err: err.message },
      'elasticsearch unavailable at start-up; search sync will retry',
    ),
  );

  const rateLimiter = new RateLimiter(sharedRedis());
  const common = { prefix: env.QUEUE_PREFIX };

  const emailWorker = new Worker<EmailJobData>(
    QUEUE_NAMES.email,
    createEmailProcessor({ workerId, rateLimiter }),
    {
      ...common,
      connection: createRedis('worker-email'),
      concurrency: env.WORKER_CONCURRENCY,
      // Lock must outlive the longest SMTP exchange.
      lockDuration: Math.max(60_000, env.SMTP_TIMEOUT_MS * 2),
      stalledInterval: 30_000,
      maxStalledCount: 5,
    },
  );

  const slackWorker = new Worker<SlackJobData>(QUEUE_NAMES.slack, createSlackProcessor(), {
    ...common,
    connection: createRedis('worker-slack'),
    concurrency: 2,
  });

  const searchWorker = new Worker<SearchJobData>(
    QUEUE_NAMES.search,
    async () => {
      await ensureEmailIndex();
      return syncAllDirty();
    },
    { ...common, connection: createRedis('worker-search'), concurrency: 1 },
  );

  for (const w of [emailWorker, slackWorker, searchWorker]) {
    w.on('failed', (job, err) =>
      logger.warn(
        { queue: w.name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
        'job failed',
      ),
    );
    w.on('error', (err) => logger.error({ queue: w.name, err: err.message }, 'worker error'));
  }

  const relayer = new OutboxRelayer();
  await relayer.start();

  // Redis coming back after an outage: flush outbox rows that could not be
  // published while it was down.
  let wasDisconnected = false;
  sharedRedis().on('end', () => (wasDisconnected = true));
  sharedRedis().on('close', () => (wasDisconnected = true));
  sharedRedis().on('ready', () => {
    if (wasDisconnected) {
      wasDisconnected = false;
      relayer.trigger('redis-ready');
    }
  });

  await runStartupRecovery().catch((err: Error) =>
    logger.error({ err: err.message }, 'startup reconciliation failed'),
  );
  logger.info({ workerId }, 'worker ready');

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down; waiting for in-flight jobs');
    const force = setTimeout(() => {
      logger.error('graceful shutdown timed out');
      process.exit(1);
    }, 55_000);
    force.unref();
    try {
      await relayer.stop();
      // close() stops fetching new jobs and waits for active ones to finish,
      // so no SMTP submission is cut off mid-flight by a normal shutdown.
      await Promise.all([emailWorker.close(), slackWorker.close(), searchWorker.close()]);
      await closeQueues();
      await closeSharedRedis();
      await closeEs();
      await prisma.$disconnect();
      logger.info('worker stopped cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal(
    { err: (err as Error).message, stack: (err as Error).stack },
    'worker failed to start',
  );
  process.exit(1);
});
