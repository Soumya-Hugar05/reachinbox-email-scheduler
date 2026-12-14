import type { Page, Route } from '@playwright/test';

/**
 * MOCKED backend for Playwright UI tests. Stateful enough to follow a
 * schedule → list flow. This is not the real API.
 */
export interface MockState {
  signedIn: boolean;
  emails: Array<Record<string, unknown>>;
  scheduleRequests: Array<{ headers: Record<string, string>; body: Record<string, unknown> }>;
}

const user = { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl: null, isAdmin: true };
const sender = {
  id: 's1',
  name: 'Sales',
  email: 'sales@ethereal.email',
  smtpHost: 'smtp.ethereal.email',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: 'sales@ethereal.email',
  hourlyLimit: null,
  effectiveHourlyLimit: 200,
  isEthereal: true,
  etherealInboxUrl: null,
  verifiedAt: '2027-01-01T00:00:00.000Z',
  createdAt: '2027-01-01T00:00:00.000Z',
};
const config = {
  googleConfigured: true,
  slackConfigured: true,
  defaultSenderAvailable: false,
  limits: { minSendDelayMs: 2000, maxEmailsPerHourPerSender: 200, maxRecipientsPerCampaign: 10000, rateLimitWindowMs: 3600000 },
};

export async function installMockApi(page: Page, initial: Partial<MockState> = {}): Promise<MockState> {
  const state: MockState = { signedIn: true, emails: [], scheduleRequests: [], ...initial };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: status === 204 ? '' : JSON.stringify(body) });
  const paged = (data: unknown[]) => ({ data, meta: { page: 1, pageSize: 25, total: data.length, totalPages: 1 } });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /api/config') return json(route, { data: config });
    if (key === 'GET /api/auth/me')
      return state.signedIn ? json(route, { data: { user, csrfToken: 'csrf-e2e' } }) : json(route, { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } }, 401);
    if (!state.signedIn) return json(route, { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } }, 401);
    if (key === 'POST /api/auth/logout') {
      state.signedIn = false;
      return json(route, null, 204);
    }
    if (key === 'GET /api/senders') return json(route, { data: [sender] });
    if (key === 'GET /api/emails/stats')
      return json(route, { data: { scheduled: state.emails.filter((e) => e.status !== 'SENT').length, sent: state.emails.filter((e) => e.status === 'SENT').length, byStatus: {} } });
    if (key === 'GET /api/emails/scheduled') return json(route, paged(state.emails.filter((e) => e.status !== 'SENT')));
    if (key === 'GET /api/emails/sent') return json(route, paged(state.emails.filter((e) => e.status === 'SENT')));
    if (key === 'GET /api/emails/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json(route, paged(state.emails.filter((e) => String(e.recipient).includes(q) || String(e.subject).toLowerCase().includes(q))));
    }
    if (key === 'POST /api/emails/schedule') {
      const body = req.postDataJSON() as Record<string, unknown>;
      state.scheduleRequests.push({ headers: req.headers(), body });
      const recipients = body.recipients as string[];
      recipients.forEach((r, i) =>
        state.emails.push({
          id: `e${state.emails.length + 1}`,
          campaignId: 'c1',
          recipient: r,
          subject: body.subject,
          senderEmail: sender.email,
          senderName: sender.name,
          status: 'SCHEDULED',
          scheduledAt: new Date(Date.parse(body.startAt as string) + i * 2000).toISOString(),
          nextEligibleAt: new Date(Date.parse(body.startAt as string) + i * 2000).toISOString(),
          sentAt: null,
          attemptCount: 0,
          failureReason: null,
          previewUrl: null,
          updatedAt: new Date().toISOString(),
        }),
      );
      return json(
        route,
        {
          data: {
            replayed: false,
            queued: true,
            campaign: { id: 'c1', recipientCount: recipients.length, startAt: body.startAt, delayMs: body.delayMs, hourlyLimit: body.hourlyLimit, firstSendAt: body.startAt, lastPlannedSendAt: body.startAt },
            recipients: { accepted: recipients.length, invalid: 0, duplicates: 0, invalidSamples: [] },
          },
        },
        201,
      );
    }
    if (key === 'GET /api/integrations/slack/status')
      return json(route, { data: { configured: true, connected: false, status: 'NOT_CONNECTED', teamName: null, channelName: null, configurationUrl: null, connectedAt: null, lastError: null, lastNotification: null } });
    return json(route, { error: { code: 'NOT_FOUND', message: `Unmocked ${key}` } }, 404);
  });
  return state;
}
