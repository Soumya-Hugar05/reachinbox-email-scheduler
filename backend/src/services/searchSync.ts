import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';
import { bulkIndexEmails, type EmailDocument } from '../integrations/elasticsearch/emailIndex.js';
import { searchQueue } from '../queues/index.js';

const BUCKET_MS = 500;

/**
 * Requests an Elasticsearch sync for rows changed so far.
 *
 * Job IDs are time-bucketed and the job for bucket B is delayed until B has
 * ended. Callers invoke this *after* their DB commit, so every change that
 * requested bucket B is committed before B's job queries dirty rows — no
 * update can be missed, and bursts collapse into one job per bucket.
 */
export async function requestSearchSync(reason: string): Promise<void> {
  const now = Date.now();
  const bucket = Math.floor(now / BUCKET_MS);
  const delay = (bucket + 1) * BUCKET_MS - now + 25;
  try {
    await searchQueue().add('sync', { reason }, { jobId: `search-${bucket}`, delay });
  } catch (err) {
    // Not fatal: the row stays dirty (version > indexedVersion) and is picked
    // up by the next sync request or the worker's startup sweep.
    logger.warn({ err: (err as Error).message, reason }, 'could not enqueue search sync');
  }
}

interface DirtyRow {
  id: string;
  userId: string;
  campaignId: string;
  senderId: string;
  senderEmail: string;
  recipient: string;
  subject: string;
  body: string;
  status: EmailDocument['status'];
  scheduledAt: Date;
  nextEligibleAt: Date;
  sentAt: Date | null;
  failureReason: string | null;
  attemptCount: number;
  previewUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/** Indexes one batch of dirty rows. Returns how many rows were synced. */
export async function syncDirtyBatch(limit = 500): Promise<{ synced: number; failed: number }> {
  const rows = await prisma.$queryRaw<DirtyRow[]>`
    SELECT e."id", e."userId", e."campaignId", e."senderId", s."email" AS "senderEmail",
           e."recipient", c."subject", c."body", e."status", e."scheduledAt", e."nextEligibleAt",
           e."sentAt", e."failureReason", e."attemptCount", e."previewUrl", e."createdAt",
           e."updatedAt", e."version"
    FROM "scheduled_emails" e
    JOIN "email_campaigns" c ON c."id" = e."campaignId"
    JOIN "senders" s ON s."id" = e."senderId"
    WHERE e."version" > e."indexedVersion"
    ORDER BY e."updatedAt"
    LIMIT ${limit}`;
  if (rows.length === 0) return { synced: 0, failed: 0 };

  const { synced, failed } = await bulkIndexEmails(
    rows.map((r) => ({
      version: r.version,
      doc: {
        emailId: r.id,
        userId: r.userId,
        campaignId: r.campaignId,
        senderId: r.senderId,
        senderEmail: r.senderEmail,
        recipient: r.recipient,
        subject: r.subject,
        body: r.body,
        status: r.status,
        scheduledAt: r.scheduledAt.toISOString(),
        nextEligibleAt: r.nextEligibleAt.toISOString(),
        sentAt: r.sentAt?.toISOString() ?? null,
        failureReason: r.failureReason,
        attemptCount: r.attemptCount,
        previewUrl: r.previewUrl,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      },
    })),
  );

  if (synced.length > 0) {
    const ids = synced.map((s) => s.id);
    const versions = synced.map((s) => s.version);
    // Only moves forward; a concurrent newer change keeps the row dirty.
    await prisma.$executeRaw`
      UPDATE "scheduled_emails" AS e
      SET "indexedVersion" = v.version
      FROM unnest(${ids}::uuid[], ${versions}::int[]) AS v(id, version)
      WHERE e."id" = v.id AND e."indexedVersion" < v.version`;
  }
  if (failed.length > 0) {
    logger.warn(
      { failed: failed.slice(0, 5), count: failed.length },
      'elasticsearch rejected documents',
    );
  }
  return { synced: synced.length, failed: failed.length };
}

/** Drains all dirty rows. Throws if Elasticsearch is unreachable so the job retries. */
export async function syncAllDirty(maxBatches = 200): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const { synced, failed } = await syncDirtyBatch();
    total += synced;
    if (synced === 0) {
      if (failed > 0) throw new Error(`${failed} documents could not be indexed`);
      break;
    }
  }
  return total;
}

export async function countDirty(): Promise<number> {
  const [row] = await prisma.$queryRaw<Array<{ count: bigint }>>(
    Prisma.sql`SELECT count(*)::bigint AS count FROM "scheduled_emails" WHERE "version" > "indexedVersion"`,
  );
  return Number(row?.count ?? 0);
}
