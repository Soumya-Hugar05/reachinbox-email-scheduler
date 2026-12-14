import { Prisma } from '@prisma/client';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import type { ScheduleInput } from '../validators/schemas.js';
import { sha256 } from '../utils/crypto.js';
import { analyzeRecipients } from '../utils/email.js';
import { AppError, badRequest, conflict, notFound, tooManyRequests } from '../utils/errors.js';
import { computeInitialSchedule, effectiveDelayMs } from '../utils/scheduling.js';
import { PENDING_STATUSES } from '../utils/statusMachine.js';
import { OutboxEvent, relayOutbox, writeOutbox } from './outbox.js';

const INSERT_CHUNK = 2000;

export interface ScheduleResult {
  replayed: boolean;
  queued: boolean;
  campaign: {
    id: string;
    senderId: string;
    subject: string;
    recipientCount: number;
    startAt: string;
    delayMs: number;
    hourlyLimit: number;
    firstSendAt: string;
    lastPlannedSendAt: string;
    createdAt: string;
  };
  recipients: { accepted: number; invalid: number; duplicates: number; invalidSamples: string[] };
}

function canonicalHash(input: ScheduleInput, recipients: string[]): string {
  return sha256(
    JSON.stringify({
      senderId: input.senderId,
      subject: input.subject,
      body: input.body,
      recipients,
      startAt: new Date(input.startAt).toISOString(),
      delayMs: input.delayMs,
      hourlyLimit: input.hourlyLimit,
    }),
  );
}

async function replay(userId: string, key: string, hash: string): Promise<ScheduleResult | null> {
  const existing = await prisma.emailCampaign.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
  });
  if (!existing) return null;
  if (existing.requestHash !== hash) {
    throw conflict('This idempotency key was already used for a different request', {
      code: 'IDEMPOTENCY_KEY_REUSED',
      campaignId: existing.id,
    });
  }
  const [first, last, pendingOutbox] = await Promise.all([
    prisma.scheduledEmail.findFirst({
      where: { campaignId: existing.id },
      orderBy: { sequence: 'asc' },
      select: { scheduledAt: true },
    }),
    prisma.scheduledEmail.findFirst({
      where: { campaignId: existing.id },
      orderBy: { sequence: 'desc' },
      select: { scheduledAt: true },
    }),
    prisma.transactionalOutbox.count({ where: { aggregateId: existing.id, status: 'PENDING' } }),
  ]);
  return {
    replayed: true,
    queued: pendingOutbox === 0,
    campaign: {
      id: existing.id,
      senderId: existing.senderId,
      subject: existing.subject,
      recipientCount: existing.recipientCount,
      startAt: existing.startAt.toISOString(),
      delayMs: existing.delayMs,
      hourlyLimit: existing.hourlyLimit,
      firstSendAt: (first?.scheduledAt ?? existing.startAt).toISOString(),
      lastPlannedSendAt: (last?.scheduledAt ?? existing.startAt).toISOString(),
      createdAt: existing.createdAt.toISOString(),
    },
    recipients: {
      accepted: existing.recipientCount,
      invalid: 0,
      duplicates: 0,
      invalidSamples: [],
    },
  };
}

/**
 * Creates a campaign and its emails in one transaction together with an
 * outbox event. Jobs are published to BullMQ from the outbox *after* commit,
 * so a Redis failure can delay — but never lose — scheduled emails.
 */
export async function scheduleCampaign(
  userId: string,
  input: ScheduleInput,
  idempotencyKey: string,
): Promise<ScheduleResult> {
  const analysis = analyzeRecipients(input.recipients);
  if (analysis.valid.length === 0) {
    throw badRequest('No valid recipient email addresses were provided', {
      invalid: analysis.invalid.length,
      duplicates: analysis.duplicates.length,
    });
  }
  if (analysis.valid.length > env.MAX_RECIPIENTS_PER_CAMPAIGN) {
    throw badRequest(`A campaign can have at most ${env.MAX_RECIPIENTS_PER_CAMPAIGN} recipients`);
  }

  const hash = canonicalHash(input, analysis.valid);
  const replayed = await replay(userId, idempotencyKey, hash);
  if (replayed) return replayed;

  const sender = await prisma.sender.findFirst({
    where: { id: input.senderId, userId, archivedAt: null },
    select: { id: true },
  });
  if (!sender) throw notFound('Sender not found');

  const pending = await prisma.scheduledEmail.count({
    where: { userId, status: { in: [...PENDING_STATUSES] } },
  });
  if (pending + analysis.valid.length > env.MAX_PENDING_EMAILS_PER_USER) {
    throw tooManyRequests(
      `You already have ${pending} emails waiting to be sent. The limit is ${env.MAX_PENDING_EMAILS_PER_USER}; try again later.`,
    );
  }

  const delayMs = effectiveDelayMs(input.delayMs, env.MIN_SEND_DELAY_MS);
  const startAt = new Date(input.startAt);
  const times = computeInitialSchedule(startAt, analysis.valid.length, delayMs);

  let campaignId: string;
  try {
    campaignId = await prisma.$transaction(
      async (tx) => {
        const campaign = await tx.emailCampaign.create({
          data: {
            userId,
            senderId: sender.id,
            subject: input.subject,
            body: input.body,
            startAt,
            delayMs,
            hourlyLimit: input.hourlyLimit,
            recipientCount: analysis.valid.length,
            idempotencyKey,
            requestHash: hash,
          },
          select: { id: true },
        });
        for (let i = 0; i < analysis.valid.length; i += INSERT_CHUNK) {
          await tx.scheduledEmail.createMany({
            data: analysis.valid.slice(i, i + INSERT_CHUNK).map((recipient, j) => ({
              campaignId: campaign.id,
              userId,
              senderId: sender.id,
              recipient,
              sequence: i + j,
              scheduledAt: times[i + j]!,
              nextEligibleAt: times[i + j]!,
            })),
          });
        }
        await writeOutbox(tx, {
          aggregateType: 'EmailCampaign',
          aggregateId: campaign.id,
          eventType: OutboxEvent.EnqueueCampaign,
          payload: { campaignId: campaign.id },
        });
        return campaign.id;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (err) {
    // Concurrent request with the same idempotency key won the race.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const again = await replay(userId, idempotencyKey, hash);
      if (again) return again;
    }
    throw err;
  }

  // Fast path: publish immediately. If Redis is down this fails harmlessly;
  // the worker's relayer publishes the pending outbox row later.
  let queued = false;
  try {
    await relayOutbox();
    queued =
      (await prisma.transactionalOutbox.count({
        where: { aggregateId: campaignId, status: 'PENDING' },
      })) === 0;
  } catch (err) {
    logger.warn(
      { err: (err as Error).message, campaignId },
      'immediate outbox relay failed; worker will retry',
    );
  }

  const result = await replay(userId, idempotencyKey, hash);
  if (!result) throw new AppError(500, 'INTERNAL_ERROR', 'Campaign was not persisted');
  return {
    ...result,
    replayed: false,
    queued,
    recipients: {
      accepted: analysis.valid.length,
      invalid: analysis.invalid.length,
      duplicates: analysis.duplicates.length,
      invalidSamples: analysis.invalid.slice(0, 10),
    },
  };
}
