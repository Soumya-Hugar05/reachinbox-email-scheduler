import { z } from 'zod';
import { env } from '../config/env.js';

export const uuidParam = z.object({ id: z.uuid('Invalid id') });

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const EMAIL_STATUSES = [
  'SCHEDULED',
  'PROCESSING',
  'RATE_LIMITED',
  'RETRYING',
  'SENT',
  'FAILED',
  'DELIVERY_UNKNOWN',
] as const;

export const listEmailsQuery = paginationQuery.extend({
  status: z.enum(EMAIL_STATUSES).optional(),
  campaignId: z.uuid().optional(),
});

const statusList = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (!v) return undefined;
    const parts = v
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    for (const p of parts) {
      if (!(EMAIL_STATUSES as readonly string[]).includes(p)) {
        ctx.addIssue({ code: 'custom', message: `Unknown status "${p}"` });
        return z.NEVER;
      }
    }
    return parts as Array<(typeof EMAIL_STATUSES)[number]>;
  });

export const searchQuery = paginationQuery
  .extend({
    q: z.string().trim().max(200).optional(),
    status: statusList,
    view: z.enum(['scheduled', 'sent', 'all']).default('all'),
    dateField: z.enum(['scheduledAt', 'sentAt', 'createdAt']).default('scheduledAt'),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((v) => !v.from || !v.to || new Date(v.from) <= new Date(v.to), {
    message: '"from" must be before "to"',
    path: ['from'],
  });

const MAX_DELAY_MS = 24 * 3600 * 1000;

export const scheduleBody = z
  .object({
    senderId: z.uuid('Choose a sender'),
    subject: z.string().trim().min(1, 'Subject is required').max(998, 'Subject is too long'),
    body: z
      .string()
      .min(1, 'Email body is required')
      .max(100_000, 'Email body is too long (100 KB max)'),
    recipients: z
      .array(z.string().max(320))
      .min(1, 'Add at least one recipient')
      .max(env.MAX_RECIPIENTS_PER_CAMPAIGN * 2, 'Too many recipients'),
    startAt: z.iso.datetime({
      offset: true,
      message: 'startAt must be an ISO-8601 timestamp with timezone',
    }),
    delayMs: z.coerce.number().int().min(0).max(MAX_DELAY_MS, 'Delay cannot exceed 24 hours'),
    hourlyLimit: z.coerce
      .number()
      .int()
      .min(1, 'Hourly limit must be at least 1')
      .max(
        env.MAX_EMAILS_PER_HOUR_PER_SENDER,
        `Hourly limit cannot exceed the server maximum of ${env.MAX_EMAILS_PER_HOUR_PER_SENDER}`,
      ),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Idempotency key must be at least 8 characters')
      .max(200)
      .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency key contains invalid characters')
      .optional(),
  })
  .refine(
    (v) => {
      const t = new Date(v.startAt).getTime();
      return t <= Date.now() + 366 * 24 * 3600 * 1000;
    },
    { message: 'Start time must be within one year', path: ['startAt'] },
  );

export type ScheduleInput = z.infer<typeof scheduleBody>;

const smtpSender = z.object({
  type: z.literal('smtp'),
  name: z.string().trim().min(1).max(100),
  email: z.email().max(254),
  smtpHost: z.string().trim().min(1).max(255),
  smtpPort: z.coerce.number().int().min(1).max(65535),
  smtpSecure: z.boolean().default(false),
  smtpUser: z.string().trim().min(1).max(255),
  smtpPass: z.string().min(1).max(500),
  hourlyLimit: z.coerce.number().int().min(1).max(env.MAX_EMAILS_PER_HOUR_PER_SENDER).nullish(),
});

const etherealSender = z.object({
  type: z.literal('ethereal'),
  name: z.string().trim().min(1).max(100),
  hourlyLimit: z.coerce.number().int().min(1).max(env.MAX_EMAILS_PER_HOUR_PER_SENDER).nullish(),
});

const defaultSender = z.object({
  type: z.literal('default'),
  name: z.string().trim().min(1).max(100),
  hourlyLimit: z.coerce.number().int().min(1).max(env.MAX_EMAILS_PER_HOUR_PER_SENDER).nullish(),
});

export const createSenderBody = z.discriminatedUnion('type', [
  smtpSender,
  etherealSender,
  defaultSender,
]);
export type CreateSenderInput = z.infer<typeof createSenderBody>;

export const updateSenderBody = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    hourlyLimit: z.coerce
      .number()
      .int()
      .min(1)
      .max(env.MAX_EMAILS_PER_HOUR_PER_SENDER)
      .nullable()
      .optional(),
    smtpPass: z.string().min(1).max(500).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateSenderInput = z.infer<typeof updateSenderBody>;

export const oauthCallbackQuery = z.object({
  code: z.string().min(1).max(2048).optional(),
  state: z.string().min(1).max(512).optional(),
  error: z.string().max(200).optional(),
});
