import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../config/env.js';
import { sharedRedis } from '../config/redis.js';

export const QUEUE_NAMES = {
  email: 'email-send',
  slack: 'slack-notify',
  search: 'search-sync',
} as const;

export interface EmailJobData {
  emailId: string;
  /** Rate-limiter slot reserved for this job (epoch ms), if any. */
  reservedSlot?: number;
}
export interface SlackJobData {
  notificationId: string;
}
export interface SearchJobData {
  reason: string;
}

/** Deterministic job IDs: re-adding an existing job is a no-op in BullMQ. */
export const emailJobId = (emailId: string) => `email-${emailId}`;
export const slackJobId = (notificationId: string) => `slack-${notificationId}`;

export const EMAIL_JOB_OPTIONS: JobsOptions = {
  // These attempts only cover infrastructure errors (DB/Redis unavailable).
  // SMTP retries are controlled by the processor via MAX_SEND_ATTEMPTS and
  // never rely on BullMQ blindly re-running a send.
  attempts: 10,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
  removeOnFail: { age: 14 * 24 * 3600 },
};

const queues = new Map<string, Queue>();

function getQueue<T>(name: string, defaultJobOptions: JobsOptions): Queue<T> {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: sharedRedis(),
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions,
    });
    queues.set(name, q);
  }
  return q as Queue<T>;
}

export const emailQueue = () => getQueue<EmailJobData>(QUEUE_NAMES.email, EMAIL_JOB_OPTIONS);

export const slackQueue = () =>
  getQueue<SlackJobData>(QUEUE_NAMES.slack, {
    attempts: 8,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
    removeOnFail: { age: 14 * 24 * 3600 },
  });

export const searchQueue = () =>
  getQueue<SearchJobData>(QUEUE_NAMES.search, {
    attempts: 12,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: true,
    removeOnFail: { age: 24 * 3600, count: 100 },
  });

export function allQueues(): Queue[] {
  return [emailQueue(), slackQueue(), searchQueue()] as Queue[];
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
