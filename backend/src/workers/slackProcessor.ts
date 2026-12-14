import { UnrecoverableError, type Job } from 'bullmq';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import type { SlackJobData } from '../queues/index.js';
import { decrypt } from '../utils/crypto.js';
import {
  postToWebhook,
  rateLimitMessage,
  SlackApiError,
  type SlackMessage,
} from '../integrations/slack/slackClient.js';

export type PostFn = (webhookUrl: string, message: SlackMessage) => Promise<void>;

/**
 * Delivers one persisted rate-limit notification. The notification row is
 * the deduplication record: SENT / SKIPPED rows are never posted again.
 * The connection is read at delivery time, so reconnecting Slack takes
 * effect immediately without restarting anything.
 */
export function createSlackProcessor(post: PostFn = postToWebhook) {
  return async function processSlack(job: Job<SlackJobData>): Promise<string> {
    const n = await prisma.rateLimitNotification.findUnique({
      where: { id: job.data.notificationId },
      include: { sender: { select: { email: true } }, user: { select: { slackConnection: true } } },
    });
    if (!n) return 'missing';
    if (n.status === 'SENT' || n.status === 'SKIPPED') return 'already-final';

    const conn = n.user.slackConnection;
    if (!conn || conn.status !== 'ACTIVE') {
      await prisma.rateLimitNotification.update({
        where: { id: n.id },
        data: { status: 'SKIPPED', lastError: 'Slack is not connected' },
      });
      return 'skipped';
    }

    try {
      await post(
        decrypt(conn.webhookUrlEnc),
        rateLimitMessage({
          senderEmail: n.sender.email,
          hourlyLimit: n.hourlyLimit,
          scope: n.limitScope,
          windowStart: n.windowStart,
          nextEligibleAt: n.nextEligibleAt,
        }),
      );
    } catch (err) {
      const message = (err as Error).message.slice(0, 500);
      if (err instanceof SlackApiError && err.revoked) {
        await prisma.$transaction([
          prisma.slackConnection.update({
            where: { id: conn.id },
            data: { status: 'REVOKED', revokedAt: new Date(), lastError: message },
          }),
          prisma.rateLimitNotification.update({
            where: { id: n.id },
            data: { status: 'SKIPPED', attempts: { increment: 1 }, lastError: message },
          }),
        ]);
        logger.warn({ userId: n.userId }, 'slack webhook revoked; connection marked REVOKED');
        return 'revoked';
      }
      const retryable = !(err instanceof SlackApiError) || err.retryable;
      const final = !retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await prisma.rateLimitNotification.update({
        where: { id: n.id },
        data: {
          attempts: { increment: 1 },
          lastError: message,
          status: final ? 'FAILED' : 'PENDING',
        },
      });
      if (!retryable) throw new UnrecoverableError(message);
      throw err; // BullMQ retries with exponential back-off
    }

    await prisma.rateLimitNotification.update({
      where: { id: n.id },
      data: { status: 'SENT', sentAt: new Date(), attempts: { increment: 1 }, lastError: null },
    });
    logger.info(
      { notificationId: n.id, senderId: n.senderId },
      'slack rate-limit notification sent',
    );
    return 'sent';
  };
}
