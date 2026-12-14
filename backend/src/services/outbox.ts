import type { Prisma } from '@prisma/client';
import { type TransactionalOutbox } from '@prisma/client';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { emailJobId, emailQueue, type EmailJobData } from '../queues/index.js';
import { CLAIMABLE_STATUSES } from '../utils/statusMachine.js';
import { retryDelayMs } from '../utils/scheduling.js';
import { requestSearchSync } from './searchSync.js';

export const OUTBOX_CHANNEL = 'reachinbox_outbox';

export const OutboxEvent = {
  EnqueueCampaign: 'ENQUEUE_CAMPAIGN',
} as const;

const MAX_OUTBOX_ATTEMPTS = 50;

/** Writes an outbox row inside the caller's transaction and wakes listeners on commit. */
export async function writeOutbox(
  tx: Prisma.TransactionClient,
  event: {
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    payload: Prisma.InputJsonValue;
  },
): Promise<string> {
  const row = await tx.transactionalOutbox.create({ data: event, select: { id: true } });
  // NOTIFY is transactional: it is delivered only if the transaction commits.
  await tx.$executeRaw`SELECT pg_notify(${OUTBOX_CHANNEL}, ${row.id})`;
  return row.id;
}

/**
 * Adds BullMQ jobs for every still-pending email of a campaign, in pages.
 * Job IDs are deterministic, so repeating this (after a crash or from two
 * relays at once) never creates duplicate jobs.
 */
export async function enqueueCampaignJobs(campaignId: string): Promise<number> {
  const batchSize = env.OUTBOX_BATCH_SIZE;
  let cursor = -1;
  let added = 0;
  for (;;) {
    const emails = await prisma.scheduledEmail.findMany({
      where: { campaignId, sequence: { gt: cursor }, status: { in: [...CLAIMABLE_STATUSES] } },
      orderBy: { sequence: 'asc' },
      take: batchSize,
      select: { id: true, sequence: true, nextEligibleAt: true },
    });
    if (emails.length === 0) break;
    const now = Date.now();
    await emailQueue().addBulk(
      emails.map((e) => ({
        name: 'send',
        data: { emailId: e.id } satisfies EmailJobData,
        opts: { jobId: emailJobId(e.id), delay: Math.max(0, e.nextEligibleAt.getTime() - now) },
      })),
    );
    added += emails.length;
    cursor = emails[emails.length - 1]!.sequence;
    if (emails.length < batchSize) break;
  }
  return added;
}

async function handle(row: TransactionalOutbox): Promise<void> {
  switch (row.eventType) {
    case OutboxEvent.EnqueueCampaign: {
      const { campaignId } = row.payload as { campaignId: string };
      const n = await enqueueCampaignJobs(campaignId);
      logger.info({ campaignId, jobs: n }, 'campaign jobs enqueued');
      await requestSearchSync(`campaign:${campaignId}`);
      return;
    }
    default:
      throw new Error(`Unknown outbox event type ${row.eventType}`);
  }
}

export interface RelayResult {
  processed: number;
  failed: number;
  /** Earliest time a failed row becomes retryable, if any. */
  nextRetryAt: Date | null;
}

/** Handles one locked row inside the caller's transaction. Returns true on success. */
async function processRow(
  tx: Prisma.TransactionClient,
  row: TransactionalOutbox,
): Promise<boolean> {
  try {
    await handle(row);
    await tx.transactionalOutbox.update({
      where: { id: row.id },
      data: {
        status: 'PROCESSED',
        processedAt: new Date(),
        attempts: { increment: 1 },
        lastError: null,
      },
    });
    return true;
  } catch (err) {
    const attempts = row.attempts + 1;
    const message = (err as Error).message.slice(0, 1000);
    await tx.transactionalOutbox.update({
      where: { id: row.id },
      data: {
        attempts,
        lastError: message,
        status: attempts >= MAX_OUTBOX_ATTEMPTS ? 'FAILED' : 'PENDING',
        availableAt: new Date(Date.now() + retryDelayMs(attempts, 1000, 5 * 60_000)),
      },
    });
    logger.warn({ outboxId: row.id, attempts, err: message }, 'outbox event failed; will retry');
    return false;
  }
}

/**
 * Processes pending outbox rows. Rows are claimed with
 * FOR UPDATE SKIP LOCKED, so the API and any number of workers can relay
 * concurrently without handling the same row twice.
 */
export async function relayOutbox(limit = 50): Promise<RelayResult> {
  let processed = 0;
  let failed = 0;
  for (;;) {
    const handled = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<TransactionalOutbox[]>`
          SELECT * FROM "transactional_outbox"
          WHERE "status" = 'PENDING' AND "availableAt" <= now()
          ORDER BY "availableAt"
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED`;
        for (const row of rows) {
          if (await processRow(tx, row)) processed++;
          else failed++;
        }
        return rows.length;
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    if (handled < limit) break;
  }

  const next = await prisma.transactionalOutbox.findFirst({
    where: { status: 'PENDING' },
    orderBy: { availableAt: 'asc' },
    select: { availableAt: true },
  });
  return { processed, failed, nextRetryAt: next?.availableAt ?? null };
}

/**
 * Publishes one specific event and reports whether it is now processed.
 * Unlike relayOutbox it *waits* for the row lock, so if a concurrent relay
 * (another request or a worker) is already publishing this row, the caller
 * sees the final outcome instead of a false "not queued".
 */
export async function relayOutboxEvent(id: string): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<TransactionalOutbox[]>`
        SELECT * FROM "transactional_outbox" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (!row) return false;
      if (row.status === 'PROCESSED') return true;
      if (row.status !== 'PENDING') return false;
      return processRow(tx, row);
    },
    { timeout: 120_000, maxWait: 10_000 },
  );
}
