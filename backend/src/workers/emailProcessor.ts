import { DelayedError, type Job } from 'bullmq';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import type { EmailJobData } from '../queues/index.js';
import {
  beginAttempt,
  claimEmail,
  failWithoutAttempt,
  finishAttempt,
  LostLockError,
  releaseEmail,
  type ClaimedEmail,
} from '../repositories/emailRepository.js';
import { recordRateLimit } from '../services/notificationService.js';
import type { RateLimiter, SendScope } from '../services/rateLimiter.js';
import { requestSearchSync } from '../services/searchSync.js';
import { decrypt } from '../utils/crypto.js';
import { effectiveHourlyLimit, retryDelayMs } from '../utils/scheduling.js';
import {
  sendMail as defaultSendMail,
  SmtpSendError,
  type OutgoingMessage,
  type SendResult,
  type SmtpCredentials,
} from '../integrations/smtp/smtpClient.js';

export type SendMailFn = (creds: SmtpCredentials, msg: OutgoingMessage) => Promise<SendResult>;

export interface EmailProcessorDeps {
  workerId: string;
  rateLimiter: RateLimiter;
  sendMail?: SendMailFn;
  config?: Partial<{
    minSendDelayMs: number;
    maxPerHour: number;
    maxAttempts: number;
    retryBaseMs: number;
    staleMs: number;
  }>;
}

export type EmailOutcome =
  | 'sent'
  | 'failed'
  | 'delivery_unknown'
  | 'skipped_terminal'
  | 'skipped_missing'
  | 'skipped_ambiguous';

/** Slot tolerance: a reservation within this many ms counts as "now". */
const SLOT_TOLERANCE_MS = 250;

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

export function buildMessage(email: ClaimedEmail): OutgoingMessage {
  return {
    from: { name: email.sender.name, address: email.sender.email },
    to: email.recipient,
    subject: email.campaign.subject,
    text: email.campaign.body,
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${escapeHtml(email.campaign.body)}</div>`,
    // Stable Message-ID per email: if a message is ever submitted twice,
    // receiving systems can recognise it as the same message.
    messageId: `<${email.id}@reachinbox.scheduler>`,
    headers: { 'X-ReachInbox-Email-Id': email.id, 'X-ReachInbox-Campaign-Id': email.campaignId },
  };
}

/**
 * Processes one email job. Sequence:
 *   claim (row lock) -> reserve rate-limit slot -> enforce min gap ->
 *   record SUBMITTING attempt -> SMTP -> finalise.
 * Throttling and back-off move the *same* job back to the delayed set
 * (DelayedError), which BullMQ does not count as a failed attempt.
 */
export function createEmailProcessor(deps: EmailProcessorDeps) {
  const cfg = {
    minSendDelayMs: env.MIN_SEND_DELAY_MS,
    maxPerHour: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
    maxAttempts: env.MAX_SEND_ATTEMPTS,
    retryBaseMs: env.RETRY_BASE_DELAY_MS,
    staleMs: env.PROCESSING_STALE_MS,
    ...deps.config,
  };
  const send = deps.sendMail ?? defaultSendMail;
  const { workerId, rateLimiter } = deps;

  async function delay(
    job: Job<EmailJobData>,
    token: string | undefined,
    at: number,
    data: EmailJobData,
  ): Promise<never> {
    await job.updateData(data);
    await job.moveToDelayed(Math.max(at, Date.now() + 10), token);
    throw new DelayedError();
  }

  return async function processEmail(
    job: Job<EmailJobData>,
    token?: string,
  ): Promise<EmailOutcome> {
    const { emailId } = job.data;
    const log = logger.child({ emailId, jobId: job.id, workerId });

    const claim = await claimEmail(emailId, workerId, cfg.staleMs);
    switch (claim.kind) {
      case 'missing':
        return 'skipped_missing';
      case 'terminal':
        log.debug({ status: claim.status }, 'email already final; nothing to do');
        return 'skipped_terminal';
      case 'ambiguous':
        log.warn('previous submission outcome unknown; marked DELIVERY_UNKNOWN');
        await requestSearchSync('ambiguous');
        return 'skipped_ambiguous';
      case 'busy':
        return delay(job, token, claim.retryAt.getTime(), { emailId });
    }

    const email = claim.email;
    const scope: SendScope = {
      senderId: email.senderId,
      campaignId: email.campaignId,
      senderGapMs: cfg.minSendDelayMs,
      campaignGapMs: Math.max(email.campaign.delayMs, cfg.minSendDelayMs),
      senderLimit: effectiveHourlyLimit(cfg.maxPerHour, email.sender.hourlyLimit),
      campaignLimit: effectiveHourlyLimit(cfg.maxPerHour, email.campaign.hourlyLimit),
    };

    if (email.sender.archivedAt) {
      await failWithoutAttempt(emailId, workerId, 'Sender was removed before the email was sent');
      await requestSearchSync('sender-removed');
      return 'failed';
    }

    // ---- 1. Rate-limit slot ------------------------------------------------
    let slot = job.data.reservedSlot;
    const nowMs = Date.now();
    const reservationUsable =
      typeof slot === 'number' &&
      rateLimiter.windowIndex(slot) === rateLimiter.windowIndex(nowMs) &&
      slot - nowMs <= SLOT_TOLERANCE_MS;

    if (typeof slot === 'number' && slot - nowMs > SLOT_TOLERANCE_MS) {
      // Woken early (e.g. promoted manually): wait for the reserved slot.
      await releaseEmail(emailId, workerId, 'SCHEDULED', new Date(slot));
      return delay(job, token, slot, { emailId, reservedSlot: slot });
    }

    if (!reservationUsable) {
      const r = await rateLimiter.reserve(scope, 0, emailId);
      // Notify only when the *current* window is full. Reservations that skip
      // future windows (long backlogs) do not announce limits for hours that
      // have not started yet.
      if (r.limited && r.limited.windowStart <= r.now && r.now < r.limited.windowEnd) {
        const nextEligible = new Date(r.slot ?? r.limited.windowEnd);
        await recordRateLimit({
          userId: email.userId,
          senderId: email.senderId,
          windowStart: new Date(r.limited.windowStart),
          nextEligibleAt: nextEligible,
          hourlyLimit: r.limited.scope === 'SENDER' ? scope.senderLimit : scope.campaignLimit,
          scope: r.limited.scope,
        });
      }
      if (r.slot === null) {
        // No capacity in the look-ahead horizon (extremely low limits): try later.
        const retryAt = r.limited?.windowEnd ?? r.now + 60_000;
        await releaseEmail(emailId, workerId, 'RATE_LIMITED', new Date(retryAt));
        await requestSearchSync('rate-limited');
        return delay(job, token, retryAt, { emailId });
      }
      slot = r.slot;
      if (slot - r.now > SLOT_TOLERANCE_MS) {
        const status = r.limited ? 'RATE_LIMITED' : 'SCHEDULED';
        await releaseEmail(emailId, workerId, status, new Date(slot));
        await requestSearchSync(status === 'RATE_LIMITED' ? 'rate-limited' : 'throttled');
        log.debug({ slot: new Date(slot).toISOString(), status }, 'reserved future send slot');
        return delay(job, token, slot, { emailId, reservedSlot: slot });
      }
    }

    // ---- 2. Minimum gap between actual sends -------------------------------
    const gap = await rateLimiter.commitSend(scope);
    if (gap.waitMs > 0) {
      const at = gap.now + gap.waitMs;
      await releaseEmail(emailId, workerId, 'SCHEDULED', new Date(at));
      return delay(job, token, at, { emailId, reservedSlot: slot });
    }

    // ---- 3. Credentials ----------------------------------------------------
    let creds: SmtpCredentials;
    try {
      creds = {
        host: email.sender.smtpHost,
        port: email.sender.smtpPort,
        secure: email.sender.smtpSecure,
        user: email.sender.smtpUser,
        pass: decrypt(email.sender.smtpPassEnc),
      };
    } catch {
      await failWithoutAttempt(emailId, workerId, 'Sender SMTP credentials could not be decrypted');
      await requestSearchSync('failed');
      return 'failed';
    }

    // ---- 4. Submission -----------------------------------------------------
    const attemptNumber = email.attemptCount + 1;
    let attemptId: string;
    try {
      attemptId = await beginAttempt(emailId, workerId, attemptNumber);
    } catch (err) {
      if (err instanceof LostLockError) return 'skipped_terminal';
      throw err;
    }

    let result: SendResult;
    try {
      result = await send(creds, buildMessage(email));
    } catch (err) {
      const e =
        err instanceof SmtpSendError
          ? err
          : new SmtpSendError('AMBIGUOUS', 'UNKNOWN', (err as Error).message);
      return handleSmtpFailure(job, token, email, attemptId, attemptNumber, e);
    }

    // SMTP accepted the message. Persist with a few in-process retries: if
    // the DB stays unreachable the row remains PROCESSING with a SUBMITTING
    // attempt and is later resolved to DELIVERY_UNKNOWN — never re-sent.
    for (let i = 0; ; i++) {
      try {
        await finishAttempt({
          emailId,
          workerId,
          attemptId,
          attemptStatus: 'ACCEPTED',
          emailStatus: 'SENT',
          smtpResponse: result.response,
          email: {
            sentAt: new Date(),
            smtpMessageId: result.messageId,
            previewUrl: result.previewUrl,
            failureReason: null,
          },
        });
        break;
      } catch (err) {
        if (i >= 4) throw err;
        await new Promise((r) => setTimeout(r, 500 * 2 ** i));
      }
    }
    log.info({ messageId: result.messageId }, 'email sent');
    await requestSearchSync('sent');
    return 'sent';
  };

  async function handleSmtpFailure(
    job: Job<EmailJobData>,
    token: string | undefined,
    email: ClaimedEmail,
    attemptId: string,
    attemptNumber: number,
    err: SmtpSendError,
  ): Promise<EmailOutcome> {
    const base = {
      emailId: email.id,
      workerId,
      attemptId,
      errorCode: err.code,
      errorMessage: err.message,
    };
    const log = logger.child({ emailId: email.id, attemptNumber, kind: err.kind, code: err.code });

    if (err.kind === 'AMBIGUOUS') {
      await finishAttempt({
        ...base,
        attemptStatus: 'UNKNOWN',
        emailStatus: 'DELIVERY_UNKNOWN',
        email: { failureReason: `Delivery could not be confirmed: ${err.message}` },
      });
      log.warn('SMTP outcome ambiguous; not retrying automatically');
      await requestSearchSync('delivery-unknown');
      return 'delivery_unknown';
    }

    if (err.kind === 'TRANSIENT' && attemptNumber < cfg.maxAttempts) {
      const at = Date.now() + retryDelayMs(attemptNumber, cfg.retryBaseMs);
      await finishAttempt({
        ...base,
        attemptStatus: 'FAILED',
        emailStatus: 'RETRYING',
        email: {
          nextEligibleAt: new Date(at),
          failureReason: `Attempt ${attemptNumber} failed: ${err.message}`,
        },
      });
      log.warn({ retryAt: new Date(at).toISOString() }, 'transient SMTP failure; retry scheduled');
      await requestSearchSync('retrying');
      return delay(job, token, at, { emailId: email.id });
    }

    const reason =
      err.kind === 'TRANSIENT'
        ? `Gave up after ${attemptNumber} attempts: ${err.message}`
        : err.message;
    await finishAttempt({
      ...base,
      attemptStatus: 'FAILED',
      emailStatus: 'FAILED',
      email: { failureReason: reason },
    });
    log.warn('email failed permanently');
    await requestSearchSync('failed');
    return 'failed';
  }
}
