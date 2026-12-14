export type EmailStatus =
  | 'SCHEDULED'
  | 'PROCESSING'
  | 'RATE_LIMITED'
  | 'RETRYING'
  | 'SENT'
  | 'FAILED'
  | 'DELIVERY_UNKNOWN';

export interface User {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  isAdmin: boolean;
}

export interface MeResponse {
  user: User;
  csrfToken: string;
}

export interface ClientConfig {
  googleConfigured: boolean;
  slackConfigured: boolean;
  defaultSenderAvailable: boolean;
  limits: {
    minSendDelayMs: number;
    maxEmailsPerHourPerSender: number;
    maxRecipientsPerCampaign: number;
    rateLimitWindowMs: number;
  };
}

export interface Sender {
  id: string;
  name: string;
  email: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hourlyLimit: number | null;
  effectiveHourlyLimit: number;
  isEthereal: boolean;
  etherealInboxUrl: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export type CreateSenderInput =
  | { type: 'ethereal'; name: string; hourlyLimit?: number | null }
  | { type: 'default'; name: string; hourlyLimit?: number | null }
  | {
      type: 'smtp';
      name: string;
      email: string;
      smtpHost: string;
      smtpPort: number;
      smtpSecure: boolean;
      smtpUser: string;
      smtpPass: string;
      hourlyLimit?: number | null;
    };

export interface Email {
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
  highlight?: Record<string, string[]>;
}

export interface EmailAttempt {
  attemptNumber: number;
  status: 'SUBMITTING' | 'ACCEPTED' | 'FAILED' | 'UNKNOWN';
  startedAt: string;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  smtpResponse: string | null;
}

export interface EmailDetail extends Email {
  body: string;
  campaign: { delayMs: number; hourlyLimit: number; startAt: string };
  attempts: EmailAttempt[];
}

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface Paged<T> {
  data: T[];
  meta: PageMeta;
}

export interface EmailStats {
  scheduled: number;
  sent: number;
  byStatus: Partial<Record<EmailStatus, number>>;
}

export interface ScheduleRequest {
  senderId: string;
  subject: string;
  body: string;
  recipients: string[];
  startAt: string;
  delayMs: number;
  hourlyLimit: number;
}

export interface ScheduleResult {
  replayed: boolean;
  queued: boolean;
  campaign: {
    id: string;
    recipientCount: number;
    startAt: string;
    delayMs: number;
    hourlyLimit: number;
    firstSendAt: string;
    lastPlannedSendAt: string;
  };
  recipients: { accepted: number; invalid: number; duplicates: number; invalidSamples: string[] };
}

export interface SlackStatus {
  configured: boolean;
  connected: boolean;
  status: 'ACTIVE' | 'REVOKED' | 'NOT_CONNECTED';
  teamName: string | null;
  channelName: string | null;
  configurationUrl: string | null;
  connectedAt: string | null;
  lastError: string | null;
  lastNotification: { status: string; createdAt: string; sentAt: string | null; lastError: string | null } | null;
}
