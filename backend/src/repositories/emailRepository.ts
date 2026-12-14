import type { AttemptStatus, EmailStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { CLAIMABLE_STATUSES, canTransition, isTerminal } from '../utils/statusMachine.js';

export interface ClaimedEmail {
  id: string;
  userId: string;
  campaignId: string;
  senderId: string;
  recipient: string;
  attemptCount: number;
  nextEligibleAt: Date;
  campaign: { subject: string; body: string; delayMs: number; hourlyLimit: number };
  sender: {
    id: string;
    name: string;
    email: string;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUser: string;
    smtpPassEnc: string;
    hourlyLimit: number | null;
    archivedAt: Date | null;
  };
}

export type ClaimResult =
  | { kind: 'claimed'; email: ClaimedEmail }
  | { kind: 'missing' }
  | { kind: 'terminal'; status: EmailStatus }
  /** Another worker holds a fresh lock; check again after `retryAt`. */
  | { kind: 'busy'; retryAt: Date }
  /** A previous worker died mid-submission; the email was moved to DELIVERY_UNKNOWN. */
  | { kind: 'ambiguous' };

interface LockedRow {
  status: EmailStatus;
  lockedAt: Date | null;
}

/**
 * Atomically claims an email for sending.
 *
 * The row is locked with SELECT ... FOR UPDATE, so two workers can never both
 * move it to PROCESSING. A PROCESSING row with a stale lock belongs to a dead
 * worker: if that worker had already started an SMTP submission (an attempt
 * row in SUBMITTING), the message may have been delivered, so the email goes
 * to DELIVERY_UNKNOWN instead of being re-sent.
 */
export async function claimEmail(
  emailId: string,
  workerId: string,
  staleMs: number,
): Promise<ClaimResult> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<LockedRow[]>`
      SELECT "status", "lockedAt" FROM "scheduled_emails" WHERE "id" = ${emailId}::uuid FOR UPDATE`;
    if (!row) return { kind: 'missing' } as const;
    if (isTerminal(row.status)) return { kind: 'terminal', status: row.status } as const;

    const now = new Date();
    if (row.status === 'PROCESSING') {
      const lockedAt = row.lockedAt ?? new Date(0);
      if (now.getTime() - lockedAt.getTime() < staleMs) {
        return { kind: 'busy', retryAt: new Date(lockedAt.getTime() + staleMs + 1000) } as const;
      }
      const lastAttempt = await tx.emailAttempt.findFirst({
        where: { emailId },
        orderBy: { attemptNumber: 'desc' },
        select: { id: true, status: true },
      });
      if (lastAttempt?.status === 'SUBMITTING') {
        await tx.emailAttempt.update({
          where: { id: lastAttempt.id },
          data: {
            status: 'UNKNOWN',
            finishedAt: now,
            errorMessage: 'Worker stopped during SMTP submission',
          },
        });
        await tx.scheduledEmail.update({
          where: { id: emailId },
          data: {
            status: 'DELIVERY_UNKNOWN',
            failureReason:
              'The worker stopped while the message was being submitted to SMTP. The server may have accepted it, so it was not re-sent automatically.',
            lockedBy: null,
            lockedAt: null,
            version: { increment: 1 },
          },
        });
        return { kind: 'ambiguous' } as const;
      }
      // Stale lock but no submission started: safe to take over.
    } else if (!CLAIMABLE_STATUSES.includes(row.status)) {
      return { kind: 'terminal', status: row.status } as const;
    }

    const email = await tx.scheduledEmail.update({
      where: { id: emailId },
      data: { status: 'PROCESSING', lockedBy: workerId, lockedAt: now, version: { increment: 1 } },
      select: {
        id: true,
        userId: true,
        campaignId: true,
        senderId: true,
        recipient: true,
        attemptCount: true,
        nextEligibleAt: true,
        campaign: { select: { subject: true, body: true, delayMs: true, hourlyLimit: true } },
        sender: {
          select: {
            id: true,
            name: true,
            email: true,
            smtpHost: true,
            smtpPort: true,
            smtpSecure: true,
            smtpUser: true,
            smtpPassEnc: true,
            hourlyLimit: true,
            archivedAt: true,
          },
        },
      },
    });
    return { kind: 'claimed', email } as const;
  });
}

/** Leaves PROCESSING without sending (throttled / rate limited / retry back-off). */
export async function releaseEmail(
  emailId: string,
  workerId: string,
  to: Extract<EmailStatus, 'SCHEDULED' | 'RATE_LIMITED' | 'RETRYING'>,
  nextEligibleAt: Date,
  failureReason?: string | null,
): Promise<boolean> {
  if (!canTransition('PROCESSING', to)) throw new Error(`Invalid transition PROCESSING -> ${to}`);
  const res = await prisma.scheduledEmail.updateMany({
    where: { id: emailId, status: 'PROCESSING', lockedBy: workerId },
    data: {
      status: to,
      nextEligibleAt,
      lockedBy: null,
      lockedAt: null,
      version: { increment: 1 },
      ...(failureReason !== undefined ? { failureReason } : {}),
    },
  });
  return res.count === 1;
}

/** Records the start of an SMTP submission. Must happen before talking to SMTP. */
export async function beginAttempt(
  emailId: string,
  workerId: string,
  attemptNumber: number,
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.scheduledEmail.updateMany({
      where: { id: emailId, status: 'PROCESSING', lockedBy: workerId },
      data: { attemptCount: attemptNumber, lockedAt: new Date() },
    });
    if (res.count !== 1) throw new LostLockError(emailId);
    const attempt = await tx.emailAttempt.create({
      data: { emailId, attemptNumber, workerId, status: 'SUBMITTING' },
      select: { id: true },
    });
    return attempt.id;
  });
}

export class LostLockError extends Error {
  constructor(emailId: string) {
    super(`Lost processing lock for email ${emailId}`);
    this.name = 'LostLockError';
  }
}

interface FinishParams {
  emailId: string;
  workerId: string;
  attemptId: string;
  attemptStatus: AttemptStatus;
  emailStatus: Extract<EmailStatus, 'SENT' | 'FAILED' | 'DELIVERY_UNKNOWN' | 'RETRYING'>;
  smtpResponse?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  email?: Prisma.ScheduledEmailUpdateManyMutationInput;
}

/** Finalises an attempt and the email state in one transaction. */
export async function finishAttempt(p: FinishParams): Promise<void> {
  if (!canTransition('PROCESSING', p.emailStatus)) {
    throw new Error(`Invalid transition PROCESSING -> ${p.emailStatus}`);
  }
  await prisma.$transaction(async (tx) => {
    await tx.emailAttempt.update({
      where: { id: p.attemptId },
      data: {
        status: p.attemptStatus,
        finishedAt: new Date(),
        smtpResponse: p.smtpResponse?.slice(0, 1000) ?? null,
        errorCode: p.errorCode ?? null,
        errorMessage: p.errorMessage?.slice(0, 1000) ?? null,
      },
    });
    const res = await tx.scheduledEmail.updateMany({
      where: { id: p.emailId, status: 'PROCESSING', lockedBy: p.workerId },
      data: {
        ...p.email,
        status: p.emailStatus,
        lockedBy: null,
        lockedAt: null,
        version: { increment: 1 },
      },
    });
    if (res.count !== 1) throw new LostLockError(p.emailId);
  });
}

/** Marks an email failed without an SMTP attempt (e.g. sender removed, credentials unreadable). */
export async function failWithoutAttempt(
  emailId: string,
  workerId: string,
  reason: string,
): Promise<void> {
  await prisma.scheduledEmail.updateMany({
    where: { id: emailId, status: 'PROCESSING', lockedBy: workerId },
    data: {
      status: 'FAILED',
      failureReason: reason,
      lockedBy: null,
      lockedAt: null,
      version: { increment: 1 },
    },
  });
}
