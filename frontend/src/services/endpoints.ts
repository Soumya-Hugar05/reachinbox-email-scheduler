import type {
  ClientConfig,
  CreateSenderInput,
  Email,
  EmailDetail,
  EmailStats,
  EmailStatus,
  MeResponse,
  Paged,
  ScheduleRequest,
  ScheduleResult,
  Sender,
  SlackStatus,
} from '../types/api';
import { apiRequest } from './apiClient';

export type EmailView = 'scheduled' | 'sent';

export interface EmailListParams {
  view: EmailView;
  page: number;
  pageSize: number;
  q?: string;
  status?: EmailStatus;
}

function qs(params: Record<string, string | number | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
}

export const api = {
  config: () => apiRequest<{ data: ClientConfig }>('/config').then((r) => r.data),
  me: () => apiRequest<{ data: MeResponse }>('/auth/me').then((r) => r.data),
  logout: () => apiRequest<void>('/auth/logout', { method: 'POST' }),

  senders: () => apiRequest<{ data: Sender[] }>('/senders').then((r) => r.data),
  createSender: (input: CreateSenderInput) =>
    apiRequest<{ data: Sender }>('/senders', { method: 'POST', body: input }).then((r) => r.data),
  verifySender: (id: string) =>
    apiRequest<{ data: Sender }>(`/senders/${id}/verify`, { method: 'POST' }).then((r) => r.data),
  deleteSender: (id: string) => apiRequest<void>(`/senders/${id}`, { method: 'DELETE' }),

  /**
   * Lists come from PostgreSQL; when a search term is present the request is
   * served by Elasticsearch, still restricted to the same view.
   */
  emails: ({ view, page, pageSize, q, status }: EmailListParams) =>
    q?.trim()
      ? apiRequest<Paged<Email>>(`/emails/search${qs({ q: q.trim(), view, status, page, pageSize })}`)
      : apiRequest<Paged<Email>>(`/emails/${view}${qs({ page, pageSize, status })}`),
  email: (id: string) => apiRequest<{ data: EmailDetail }>(`/emails/${id}`).then((r) => r.data),
  stats: () => apiRequest<{ data: EmailStats }>('/emails/stats').then((r) => r.data),
  schedule: (body: ScheduleRequest, idempotencyKey: string) =>
    apiRequest<{ data: ScheduleResult }>('/emails/schedule', {
      method: 'POST',
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    }).then((r) => r.data),

  slackStatus: () => apiRequest<{ data: SlackStatus }>('/integrations/slack/status').then((r) => r.data),
  slackDisconnect: () => apiRequest<void>('/integrations/slack/disconnect', { method: 'POST' }),
  slackTest: () => apiRequest<{ data: { delivered: boolean } }>('/integrations/slack/test', { method: 'POST' }),
};

/** Full-page navigations for OAuth (the server redirects to the provider). */
export const oauthUrls = {
  google: '/api/auth/google',
  slackConnect: '/api/integrations/slack/connect',
  queueDashboard: '/admin/queues',
};
