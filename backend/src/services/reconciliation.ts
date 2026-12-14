import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { emailJobId, emailQueue, type EmailJobData } from '../queues/index.js';
import { PENDING_STATUSES } from '../utils/statusMachine.js';
import { enqueueNotification } from './notificationService.js';
import { countDirty, requestSearchSync } from './searchSync.js';

export interface ReconcileReport {
  checked: number;
  present: number;
  readded: number;
  retried: number;
}

/**
 * Start-up reconciliation between PostgreSQL (truth) and BullMQ.
 *
 * Only *non-terminal* emails are examined, in pages, and only those whose job
 * is genuinely missing or wrongly finished are repaired. With Redis
 * persistence this is normally a no-op: existing delayed jobs are left
 * untouched, and SENT / FAILED / DELIVERY_UNKNOWN emails are never re-queued.
 */
export async function reconcileEmailJobs(batchSize = 500): Promise<ReconcileReport> {
  const report: ReconcileReport = { checked: 0, present: 0, readded: 0, retried: 0 };
  const queue = emailQueue();
  let cursor: string | undefined;

  for (;;) {
    const emails = await prisma.scheduledEmail.findMany({
      where: { status: { in: [...PENDING_STATUSES] } },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, nextEligibleAt: true },
    });
    if (emails.length === 0) break;
    cursor = emails[emails.length - 1]!.id;

    const states = await Promise.all(emails.map((e) => queue.getJobState(emailJobId(e.id))));
    const toAdd: typeof emails = [];
    for (let i = 0; i < emails.length; i++) {
      const email = emails[i]!;
      const state = states[i];
      report.checked++;
      if (state === 'unknown') {
        toAdd.push(email);
      } else if (state === 'failed') {
        const job = await queue.getJob(emailJobId(email.id));
        await job?.retry('failed');
        report.retried++;
      } else if (state === 'completed') {
        // A completed job for a still-pending email: replace it.
        const job = await queue.getJob(emailJobId(email.id));
        await job?.remove();
        toAdd.push(email);
      } else {
        report.present++;
      }
    }
    if (toAdd.length > 0) {
      const now = Date.now();
      await queue.addBulk(
        toAdd.map((e) => ({
          name: 'send',
          data: { emailId: e.id } satisfies EmailJobData,
          opts: { jobId: emailJobId(e.id), delay: Math.max(0, e.nextEligibleAt.getTime() - now) },
        })),
      );
      report.readded += toAdd.length;
    }
    if (emails.length < batchSize) break;
  }
  return report;
}

export async function requeuePendingNotifications(): Promise<number> {
  const pending = await prisma.rateLimitNotification.findMany({
    where: { status: 'PENDING' },
    select: { id: true },
    take: 1000,
  });
  for (const n of pending) await enqueueNotification(n.id);
  return pending.length;
}

export async function runStartupRecovery(): Promise<void> {
  const report = await reconcileEmailJobs();
  const notifications = await requeuePendingNotifications();
  const dirty = await countDirty();
  if (dirty > 0) await requestSearchSync('startup');
  logger.info({ ...report, notifications, searchDirty: dirty }, 'startup reconciliation complete');
}
