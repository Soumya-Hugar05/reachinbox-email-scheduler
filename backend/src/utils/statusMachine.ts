import type { EmailStatus } from '@prisma/client';

/**
 * Allowed lifecycle transitions. Terminal states (SENT, FAILED,
 * DELIVERY_UNKNOWN) have no outgoing edges: an email in a terminal state is
 * never picked up again, which is what prevents resends after restarts.
 */
export const TRANSITIONS: Record<EmailStatus, readonly EmailStatus[]> = {
  SCHEDULED: ['PROCESSING'],
  RATE_LIMITED: ['PROCESSING'],
  RETRYING: ['PROCESSING'],
  PROCESSING: ['SCHEDULED', 'RATE_LIMITED', 'RETRYING', 'SENT', 'FAILED', 'DELIVERY_UNKNOWN'],
  SENT: [],
  FAILED: [],
  DELIVERY_UNKNOWN: [],
};

export const CLAIMABLE_STATUSES: readonly EmailStatus[] = ['SCHEDULED', 'RATE_LIMITED', 'RETRYING'];
export const PENDING_STATUSES: readonly EmailStatus[] = [...CLAIMABLE_STATUSES, 'PROCESSING'];
export const TERMINAL_STATUSES: readonly EmailStatus[] = ['SENT', 'FAILED', 'DELIVERY_UNKNOWN'];

export function canTransition(from: EmailStatus, to: EmailStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: EmailStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Statuses from which `to` may be reached — used in atomic `WHERE status IN (...)` updates. */
export function predecessorsOf(to: EmailStatus): EmailStatus[] {
  return (Object.keys(TRANSITIONS) as EmailStatus[]).filter((from) =>
    TRANSITIONS[from].includes(to),
  );
}
