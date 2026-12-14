import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '../services/apiClient';
import { mockApi, renderWithProviders, testConfig } from '../test/utils';
import { ComposePage } from './ComposePage';

// Component tests against a MOCKED API (see test/utils.tsx).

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

const scheduleResult = {
  replayed: false,
  queued: true,
  campaign: { id: 'c1', recipientCount: 2, startAt: '', delayMs: 2000, hourlyLimit: 200, firstSendAt: new Date().toISOString(), lastPlannedSendAt: new Date().toISOString() },
  recipients: { accepted: 2, invalid: 0, duplicates: 0, invalidSamples: [] },
};

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('option', { name: /Sales — sales@ethereal.email/ });
  const csv = new File(['email,name\nann@x.com,Ann\nbob@y.com,Bob\nbroken,Zed\nANN@x.com,Dup\n'], 'list.csv', { type: 'text/csv' });
  await user.upload(screen.getByTestId('recipient-file'), csv);
  await user.type(screen.getByLabelText(/Subject/), 'Hello');
  await user.type(screen.getByLabelText(/^Body/), 'Hi there');
}

describe('ComposePage', () => {
  beforeEach(() => setCsrfToken('csrf-123'));
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it('parses the uploaded CSV and shows counts and a schedule summary', async () => {
    mockApi({ 'GET /api/config': () => ({ body: { data: testConfig } }), 'GET /api/senders': () => ({ body: { data: [sender] } }) });
    const user = userEvent.setup();
    renderWithProviders(<ComposePage />);
    await fillForm(user);

    const counts = screen.getByTestId('recipient-counts');
    expect(counts).toHaveTextContent('Valid2');
    expect(counts).toHaveTextContent('Invalid1');
    expect(counts).toHaveTextContent('Duplicates1');
    expect(screen.getByText(/column “email”/)).toBeInTheDocument();
    expect(screen.getByTestId('schedule-summary')).toHaveTextContent('Recipients2');
  });

  it('shows validation errors and does not call the API for an incomplete form', async () => {
    const { calls } = mockApi({ 'GET /api/config': () => ({ body: { data: testConfig } }), 'GET /api/senders': () => ({ body: { data: [sender] } }) });
    const user = userEvent.setup();
    renderWithProviders(<ComposePage />);
    await screen.findByRole('option', { name: /Sales/ });
    await user.click(screen.getByRole('button', { name: 'Schedule' }));

    expect(await screen.findByText('Subject is required.')).toBeInTheDocument();
    expect(screen.getByText('Email body is required.')).toBeInTheDocument();
    expect(screen.getByText(/at least one valid email address/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('rejects a delay below the server minimum', async () => {
    mockApi({ 'GET /api/config': () => ({ body: { data: testConfig } }), 'GET /api/senders': () => ({ body: { data: [sender] } }) });
    const user = userEvent.setup();
    renderWithProviders(<ComposePage />);
    await fillForm(user);
    await user.type(screen.getByLabelText(/Delay between emails/), '1');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByText('The server minimum is 2 s.')).toBeInTheDocument();
  });

  it('submits valid recipients with CSRF and idempotency headers, reusing the key on retry', async () => {
    let attempts = 0;
    const { calls } = mockApi({
      'GET /api/config': () => ({ body: { data: testConfig } }),
      'GET /api/senders': () => ({ body: { data: [sender] } }),
      'POST /api/emails/schedule': () =>
        ++attempts === 1 ? { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'Try again' } } } : { status: 201, body: { data: scheduleResult } },
    });
    const user = userEvent.setup();
    renderWithProviders(<ComposePage />);
    await fillForm(user);

    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findAllByText('Try again')).not.toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scheduled'));

    const posts = calls.filter((c) => c.method === 'POST' && c.path === '/api/emails/schedule');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers['X-CSRF-Token']).toBe('csrf-123');
    expect(posts[0]!.headers['Idempotency-Key']).toMatch(/^ui-/);
    expect(posts[1]!.headers['Idempotency-Key']).toBe(posts[0]!.headers['Idempotency-Key']);
    expect(posts[0]!.body).toMatchObject({
      senderId: 's1',
      subject: 'Hello',
      body: 'Hi there',
      recipients: ['ann@x.com', 'bob@y.com'],
      delayMs: 2000,
      hourlyLimit: 200,
    });
    expect(new Date((posts[0]!.body as { startAt: string }).startAt).toISOString()).toBe((posts[0]!.body as { startAt: string }).startAt);
  });

  it('uses a new idempotency key when the payload changes', async () => {
    const { calls } = mockApi({
      'GET /api/config': () => ({ body: { data: testConfig } }),
      'GET /api/senders': () => ({ body: { data: [sender] } }),
      'POST /api/emails/schedule': () => ({ status: 503, body: { error: { code: 'UNAVAILABLE', message: 'Try again' } } }),
    });
    const user = userEvent.setup();
    renderWithProviders(<ComposePage />);
    await fillForm(user);
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    await screen.findAllByText('Try again');
    await user.type(screen.getByLabelText(/Subject/), '!');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2));
    const [a, b] = calls.filter((c) => c.method === 'POST');
    expect(a!.headers['Idempotency-Key']).not.toBe(b!.headers['Idempotency-Key']);
  });
});
