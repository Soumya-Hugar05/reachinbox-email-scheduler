import type { EmailStatus } from '../types/api';

export interface StatusMeta {
  label: string;
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' | 'muted';
  description: string;
}

export const STATUS_META: Record<EmailStatus, StatusMeta> = {
  SCHEDULED: { label: 'Scheduled', tone: 'info', description: 'Waiting for its send time' },
  PROCESSING: { label: 'Sending', tone: 'info', description: 'Being submitted to SMTP now' },
  RATE_LIMITED: {
    label: 'Rate limited',
    tone: 'warning',
    description: 'Hourly limit reached — will send in the next available window',
  },
  RETRYING: { label: 'Retrying', tone: 'warning', description: 'A temporary SMTP error occurred; retry scheduled' },
  SENT: { label: 'Sent', tone: 'success', description: 'Accepted by the SMTP server' },
  FAILED: { label: 'Failed', tone: 'danger', description: 'Could not be delivered' },
  DELIVERY_UNKNOWN: {
    label: 'Delivery unknown',
    tone: 'muted',
    description: 'The SMTP server may have accepted it, but this could not be confirmed. Not re-sent automatically.',
  },
};

export const SCHEDULED_STATUSES: EmailStatus[] = ['SCHEDULED', 'PROCESSING', 'RATE_LIMITED', 'RETRYING'];
export const SENT_STATUSES: EmailStatus[] = ['SENT', 'FAILED', 'DELIVERY_UNKNOWN'];
