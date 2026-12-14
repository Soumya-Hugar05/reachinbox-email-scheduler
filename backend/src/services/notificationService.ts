import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { slackJobId, slackQueue } from '../queues/index.js';

/**
 * Persists a rate-limit notification exactly once per sender and window
 * (unique constraint) and queues its Slack delivery. Failures here never
 * affect email processing.
 */
export async function recordRateLimit(p: {
  userId: string;
  senderId: string;
  windowStart: Date;
  nextEligibleAt: Date;
  hourlyLimit: number;
  scope: 'SENDER' | 'CAMPAIGN';
}): Promise<string | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "rate_limit_notifications"
        ("id", "userId", "senderId", "windowStart", "nextEligibleAt", "hourlyLimit", "limitScope", "updatedAt")
      VALUES (gen_random_uuid(), ${p.userId}::uuid, ${p.senderId}::uuid, ${p.windowStart}, ${p.nextEligibleAt},
              ${p.hourlyLimit}, ${p.scope}, now())
      ON CONFLICT ("senderId", "windowStart") DO NOTHING
      RETURNING "id"`;
    const id = rows[0]?.id;
    if (!id) return null; // already notified for this window
    await enqueueNotification(id);
    return id;
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, senderId: p.senderId },
      'could not record rate-limit notification',
    );
    return null;
  }
}

export async function enqueueNotification(id: string): Promise<void> {
  try {
    await slackQueue().add('notify', { notificationId: id }, { jobId: slackJobId(id) });
  } catch (err) {
    // Row stays PENDING and is re-queued by the worker's start-up recovery.
    logger.warn(
      { err: (err as Error).message, notificationId: id },
      'could not queue slack notification',
    );
  }
}
