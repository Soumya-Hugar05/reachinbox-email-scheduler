import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '../types/api';
import { mockApi, renderWithProviders } from '../test/utils';
import { EmailListPage } from './EmailListPage';

// Component tests against a MOCKED API (see test/utils.tsx).

const base: Email = {
  id: 'e1',
  campaignId: 'c1',
  recipient: 'ann@x.com',
  subject: 'Quarterly update',
  senderEmail: 'sales@ethereal.email',
  senderName: 'Sales',
  status: 'SCHEDULED',
  scheduledAt: '2027-01-01T10:00:00.000Z',
  nextEligibleAt: '2027-01-01T10:00:00.000Z',
  sentAt: null,
  attemptCount: 0,
  failureReason: null,
  previewUrl: null,
  updatedAt: '2027-01-01T09:00:00.000Z',
};

const page = (data: Email[]) => ({ body: { data, meta: { page: 1, pageSize: 25, total: data.length, totalPages: Math.max(1, data.length) } } });

describe('EmailListPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists scheduled emails with their status', async () => {
    mockApi({
      'GET /api/emails/scheduled': () =>
        page([base, { ...base, id: 'e2', recipient: 'bob@y.com', status: 'RATE_LIMITED', nextEligibleAt: '2027-01-01T11:00:00.000Z' }]),
    });
    renderWithProviders(<EmailListPage view="scheduled" />);
    await screen.findByText('bob@y.com');
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText('ann@x.com')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Scheduled')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Rate limited')).toBeInTheDocument();
    expect(within(rows[2]!).getByText(/next window/)).toBeInTheDocument();
  });

  it('shows sent, failed and delivery-unknown emails with preview links and reasons', async () => {
    mockApi({
      'GET /api/emails/sent': () =>
        page([
          { ...base, status: 'SENT', sentAt: '2027-01-01T10:00:05.000Z', previewUrl: 'https://ethereal.email/message/abc' },
          { ...base, id: 'e2', status: 'FAILED', failureReason: '550 Mailbox unavailable' },
          { ...base, id: 'e3', status: 'DELIVERY_UNKNOWN', failureReason: 'Connection lost after DATA' },
        ]),
    });
    renderWithProviders(<EmailListPage view="sent" />);
    expect(await screen.findByRole('link', { name: /Preview/ })).toHaveAttribute('href', 'https://ethereal.email/message/abc');
    expect(screen.getByText('550 Mailbox unavailable')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Delivery unknown')).toBeInTheDocument();
    expect(within(table).getByText('Failed')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    mockApi({ 'GET /api/emails/scheduled': () => page([]) });
    renderWithProviders(<EmailListPage view="scheduled" />);
    expect(await screen.findByText('No scheduled emails')).toBeInTheDocument();
  });

  it('shows an error state with retry', async () => {
    let fail = true;
    mockApi({
      'GET /api/emails/scheduled': () => (fail ? { status: 500, body: { error: { code: 'INTERNAL', message: 'Database unavailable' } } } : page([base])),
    });
    const user = userEvent.setup();
    renderWithProviders(<EmailListPage view="scheduled" />);
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('ann@x.com')).toBeInTheDocument();
  });

  it('uses the search endpoint for ?q= and renders highlights safely', async () => {
    const { calls } = mockApi({
      'GET /api/emails/search': () => page([{ ...base, highlight: { subject: ['<mark>Quarterly</mark> <img src=x onerror=alert(1)>'] } }]),
    });
    renderWithProviders(<EmailListPage view="scheduled" />, { route: '/scheduled?q=quarterly' });
    const mark = await screen.findByText('Quarterly', { selector: 'mark' });
    expect(mark).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    const search = calls.find((c) => c.path === '/api/emails/search')!;
    expect(search).toBeDefined();
  });

  it('opens the detail modal with attempts', async () => {
    mockApi({
      'GET /api/emails/sent': () => page([{ ...base, status: 'SENT' }]),
      'GET /api/emails/e1': () => ({
        body: {
          data: {
            ...base,
            status: 'SENT',
            body: 'Hello Ann',
            campaign: { delayMs: 2000, hourlyLimit: 100, startAt: base.scheduledAt },
            attempts: [{ attemptNumber: 1, status: 'ACCEPTED', startedAt: base.scheduledAt, finishedAt: base.scheduledAt, errorCode: null, errorMessage: null, smtpResponse: '250 OK' }],
          },
        },
      }),
    });
    const user = userEvent.setup();
    renderWithProviders(<EmailListPage view="sent" />);
    await user.click(await screen.findByText('ann@x.com'));
    const dialog = await screen.findByRole('dialog', { name: 'Email details' });
    expect(await within(dialog).findByText('Hello Ann')).toBeInTheDocument();
    expect(within(dialog).getByText(/ACCEPTED · 250 OK/)).toBeInTheDocument();
  });
});
