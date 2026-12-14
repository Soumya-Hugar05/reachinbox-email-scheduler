import type { EmailStatus, Prisma } from '@prisma/client';
import { errors as esErrors } from '@elastic/elasticsearch';
import { prisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';
import { searchEmails } from '../integrations/elasticsearch/emailIndex.js';
import { notFound, serviceUnavailable } from '../utils/errors.js';
import { PENDING_STATUSES, TERMINAL_STATUSES } from '../utils/statusMachine.js';

export interface EmailListItem {
  id: string;
  campaignId: string;
  recipient: string;
  subject: string;
  senderEmail: string;
  senderName: string;
  status: EmailStatus;
  scheduledAt: string;
  nextEligibleAt: string;
  sentAt: string | null;
  attemptCount: number;
  failureReason: string | null;
  previewUrl: string | null;
  updatedAt: string;
}

export interface Paged<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

const listSelect = {
  id: true,
  campaignId: true,
  recipient: true,
  status: true,
  scheduledAt: true,
  nextEligibleAt: true,
  sentAt: true,
  attemptCount: true,
  failureReason: true,
  previewUrl: true,
  updatedAt: true,
  campaign: { select: { subject: true } },
  sender: { select: { email: true, name: true } },
} satisfies Prisma.ScheduledEmailSelect;

type ListRow = Prisma.ScheduledEmailGetPayload<{ select: typeof listSelect }>;

function toItem(r: ListRow): EmailListItem {
  return {
    id: r.id,
    campaignId: r.campaignId,
    recipient: r.recipient,
    subject: r.campaign.subject,
    senderEmail: r.sender.email,
    senderName: r.sender.name,
    status: r.status,
    scheduledAt: r.scheduledAt.toISOString(),
    nextEligibleAt: r.nextEligibleAt.toISOString(),
    sentAt: r.sentAt?.toISOString() ?? null,
    attemptCount: r.attemptCount,
    failureReason: r.failureReason,
    previewUrl: r.previewUrl,
    updatedAt: r.updatedAt.toISOString(),
  };
}

function meta(page: number, pageSize: number, total: number) {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

interface ListParams {
  page: number;
  pageSize: number;
  status?: EmailStatus;
  campaignId?: string;
}

async function list(
  userId: string,
  allowed: readonly EmailStatus[],
  orderBy: Prisma.ScheduledEmailOrderByWithRelationInput[],
  p: ListParams,
): Promise<Paged<EmailListItem>> {
  const statuses = p.status ? allowed.filter((s) => s === p.status) : [...allowed];
  const where: Prisma.ScheduledEmailWhereInput = {
    userId,
    status: { in: statuses },
    ...(p.campaignId ? { campaignId: p.campaignId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.scheduledEmail.count({ where }),
    prisma.scheduledEmail.findMany({
      where,
      orderBy,
      skip: (p.page - 1) * p.pageSize,
      take: p.pageSize,
      select: listSelect,
    }),
  ]);
  return { data: rows.map(toItem), meta: meta(p.page, p.pageSize, total) };
}

export const listScheduled = (userId: string, p: ListParams) =>
  list(userId, PENDING_STATUSES, [{ nextEligibleAt: 'asc' }, { id: 'asc' }], p);

export const listSent = (userId: string, p: ListParams) =>
  list(
    userId,
    TERMINAL_STATUSES,
    [{ sentAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }, { id: 'asc' }],
    p,
  );

export async function getEmail(userId: string, id: string) {
  const email = await prisma.scheduledEmail.findFirst({
    where: { id, userId },
    select: {
      ...listSelect,
      campaign: {
        select: { subject: true, body: true, delayMs: true, hourlyLimit: true, startAt: true },
      },
      attempts: {
        orderBy: { attemptNumber: 'asc' },
        select: {
          attemptNumber: true,
          status: true,
          startedAt: true,
          finishedAt: true,
          errorCode: true,
          errorMessage: true,
          smtpResponse: true,
        },
      },
    },
  });
  if (!email) throw notFound('Email not found');
  return {
    ...toItem(email),
    body: email.campaign.body,
    campaign: {
      delayMs: email.campaign.delayMs,
      hourlyLimit: email.campaign.hourlyLimit,
      startAt: email.campaign.startAt.toISOString(),
    },
    attempts: email.attempts,
  };
}

export async function emailStats(userId: string) {
  const groups = await prisma.scheduledEmail.groupBy({
    by: ['status'],
    where: { userId },
    _count: { _all: true },
  });
  const byStatus = Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<
    Record<EmailStatus, number>
  >;
  const sum = (s: readonly EmailStatus[]) => s.reduce((acc, k) => acc + (byStatus[k] ?? 0), 0);
  return { scheduled: sum(PENDING_STATUSES), sent: sum(TERMINAL_STATUSES), byStatus };
}

export interface SearchInput {
  q?: string;
  status?: EmailStatus[];
  view: 'scheduled' | 'sent' | 'all';
  dateField: 'scheduledAt' | 'sentAt' | 'createdAt';
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

/** Full-text search served by Elasticsearch, always scoped to the caller's userId. */
export async function search(
  userId: string,
  input: SearchInput,
): Promise<Paged<EmailListItem & { highlight?: Record<string, string[]> }>> {
  const viewStatuses =
    input.view === 'scheduled'
      ? PENDING_STATUSES
      : input.view === 'sent'
        ? TERMINAL_STATUSES
        : undefined;
  let statuses = input.status;
  if (viewStatuses)
    statuses = statuses ? statuses.filter((s) => viewStatuses.includes(s)) : [...viewStatuses];
  if (statuses && statuses.length === 0)
    return { data: [], meta: meta(input.page, input.pageSize, 0) };

  try {
    const res = await searchEmails({
      userId,
      q: input.q,
      statuses,
      dateField: input.dateField,
      from: input.from ? new Date(input.from) : undefined,
      to: input.to ? new Date(input.to) : undefined,
      page: input.page,
      pageSize: input.pageSize,
    });
    return {
      data: res.hits.map(({ doc, highlight }) => ({
        id: doc.emailId,
        campaignId: doc.campaignId,
        recipient: doc.recipient,
        subject: doc.subject,
        senderEmail: doc.senderEmail,
        senderName: doc.senderEmail,
        status: doc.status,
        scheduledAt: doc.scheduledAt,
        nextEligibleAt: doc.nextEligibleAt,
        sentAt: doc.sentAt,
        attemptCount: doc.attemptCount,
        failureReason: doc.failureReason,
        previewUrl: doc.previewUrl,
        updatedAt: doc.updatedAt,
        ...(highlight ? { highlight } : {}),
      })),
      meta: meta(input.page, input.pageSize, res.total),
    };
  } catch (err) {
    if (
      err instanceof esErrors.ConnectionError ||
      err instanceof esErrors.TimeoutError ||
      err instanceof esErrors.NoLivingConnectionsError
    ) {
      logger.warn({ err: (err as Error).message }, 'elasticsearch unavailable for search');
      throw serviceUnavailable(
        'Search is temporarily unavailable. Scheduling and sending are not affected.',
      );
    }
    if (err instanceof esErrors.ResponseError && err.statusCode === 404) {
      return { data: [], meta: meta(input.page, input.pageSize, 0) };
    }
    throw err;
  }
}
