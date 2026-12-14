import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { emailJobId, emailQueue } from '../../src/queues/index.js';
import { relayOutbox } from '../../src/services/outbox.js';
import { createTestSender, createUser, resetAll, sessionFor } from '../helpers/fixtures.js';

const app = createApp();

function future(ms = 3600_000) {
  return new Date(Date.now() + ms).toISOString();
}

describe('scheduling API (PostgreSQL + BullMQ)', () => {
  let user: Awaited<ReturnType<typeof createUser>>;
  let auth: { cookie: string; csrf: string };
  let senderId: string;

  beforeAll(async () => {
    await resetAll();
  });
  beforeEach(async () => {
    await resetAll();
    user = await createUser();
    auth = await sessionFor(user.id);
    senderId = (await createTestSender(user.id, 2525)).id;
  });
  afterAll(async () => {
    await resetAll();
  });

  const post = (body: object, key = `key-${Math.random().toString(36).slice(2, 12)}`) =>
    request(app)
      .post('/api/emails/schedule')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .set('Idempotency-Key', key)
      .send(body);

  const validBody = () => ({
    senderId,
    subject: 'Quarterly update',
    body: 'Hello there',
    recipients: [
      'a@example.com',
      'B@example.com',
      'b@example.com',
      'not-an-email',
      'c@example.com',
    ],
    startAt: future(),
    delayMs: 5000,
    hourlyLimit: 50,
  });

  it('serves public client config (limits, integration flags) without secrets', async () => {
    const res = await request(app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body.data.limits).toEqual({
      minSendDelayMs: expect.any(Number),
      maxEmailsPerHourPerSender: expect.any(Number),
      maxRecipientsPerCampaign: expect.any(Number),
      rateLimitWindowMs: expect.any(Number),
    });
    expect(typeof res.body.data.googleConfigured).toBe('boolean');
    expect(typeof res.body.data.slackConfigured).toBe('boolean');
    expect(JSON.stringify(res.body)).not.toMatch(/secret|pass|key/i);
  });

  it('rejects unauthenticated requests', async () => {
    const res = await request(app).get('/api/emails/scheduled');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects state-changing requests without a CSRF token', async () => {
    const res = await request(app)
      .post('/api/emails/schedule')
      .set('Cookie', auth.cookie)
      .set('Idempotency-Key', 'abcdefgh-1')
      .send(validBody());
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin state-changing requests', async () => {
    const res = await post(validBody()).set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
  });

  it('returns the current user with a CSRF token', async () => {
    const res = await request(app).get('/api/auth/me').set('Cookie', auth.cookie);
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
    expect(res.body.data.csrfToken).toBe(auth.csrf);
  });

  it('validates input with clear messages', async () => {
    const res = await post({ ...validBody(), hourlyLimit: 100_000, subject: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toContain('hourlyLimit');
    expect(paths).toContain('subject');
  });

  it('requires an idempotency key', async () => {
    const res = await request(app)
      .post('/api/emails/schedule')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .send(validBody());
    expect(res.status).toBe(400);
  });

  it('schedules: dedupes recipients, persists rows, publishes deterministic delayed jobs', async () => {
    const res = await post(validBody());
    expect(res.status).toBe(201);
    expect(res.body.data.recipients).toMatchObject({ accepted: 3, invalid: 1, duplicates: 1 });
    expect(res.body.data.queued).toBe(true);

    const emails = await prisma.scheduledEmail.findMany({ orderBy: { sequence: 'asc' } });
    expect(emails.map((e) => e.recipient)).toEqual([
      'a@example.com',
      'b@example.com',
      'c@example.com',
    ]);
    expect(emails.every((e) => e.status === 'SCHEDULED')).toBe(true);
    // Delay between consecutive planned sends.
    expect(emails[1]!.scheduledAt.getTime() - emails[0]!.scheduledAt.getTime()).toBe(5000);

    for (const e of emails) {
      const state = await emailQueue().getJobState(emailJobId(e.id));
      expect(state).toBe('delayed');
    }
    const outbox = await prisma.transactionalOutbox.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.status).toBe('PROCESSED');
  });

  it('is idempotent: same key + same payload returns the original campaign', async () => {
    const body = validBody();
    const first = await post(body, 'idem-key-001');
    const second = await post(body, 'idem-key-001');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.replayed).toBe(true);
    expect(second.body.data.campaign.id).toBe(first.body.data.campaign.id);
    expect(await prisma.emailCampaign.count()).toBe(1);
    expect(await prisma.scheduledEmail.count()).toBe(3);
  });

  it('handles concurrent duplicate submissions with the same key', async () => {
    const body = validBody();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => post(body, 'idem-concurrent-1')),
    );
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.campaign.id)).size).toBe(1);
    expect(await prisma.emailCampaign.count()).toBe(1);
    expect(await prisma.scheduledEmail.count()).toBe(3);
    expect(await emailQueue().count()).toBe(3);
  });

  it('rejects reuse of a key with a different payload', async () => {
    await post(validBody(), 'idem-key-002');
    const res = await post({ ...validBody(), subject: 'Different' }, 'idem-key-002');
    expect(res.status).toBe(409);
  });

  it("cannot schedule from another user's sender", async () => {
    const other = await createUser();
    const otherSender = await createTestSender(other.id, 2525);
    const res = await post({ ...validBody(), senderId: otherSender.id });
    expect(res.status).toBe(404);
    expect(await prisma.scheduledEmail.count()).toBe(0);
  });

  it("isolates users: lists and detail never expose another user's emails", async () => {
    const created = await post(validBody());
    expect(created.status).toBe(201);
    const email = await prisma.scheduledEmail.findFirstOrThrow();

    const other = await createUser();
    const otherAuth = await sessionFor(other.id);
    const list = await request(app).get('/api/emails/scheduled').set('Cookie', otherAuth.cookie);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(0);
    const detail = await request(app)
      .get(`/api/emails/${email.id}`)
      .set('Cookie', otherAuth.cookie);
    expect(detail.status).toBe(404);

    const own = await request(app)
      .get('/api/emails/scheduled?pageSize=2')
      .set('Cookie', auth.cookie);
    expect(own.body.data).toHaveLength(2);
    expect(own.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(own.body.data[0].subject).toBe('Quarterly update');
    expect(own.body.data[0]).not.toHaveProperty('smtpPassEnc');
  });

  it('never returns SMTP credentials from the senders API', async () => {
    const res = await request(app).get('/api/senders').set('Cookie', auth.cookie);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('smtpPass');
    expect(text).not.toContain('test-pass');
  });

  it('outbox recovery: a Redis publish failure loses nothing and is recovered later', async () => {
    const spy = vi
      .spyOn(emailQueue(), 'addBulk')
      .mockRejectedValueOnce(new Error('Redis unavailable'));
    const res = await post(validBody());
    expect(res.status).toBe(201);
    expect(res.body.data.queued).toBe(false);
    expect(await emailQueue().count()).toBe(0);
    const pending = await prisma.transactionalOutbox.findFirstOrThrow();
    expect(pending.status).toBe('PENDING');
    expect(pending.attempts).toBe(1);
    spy.mockRestore();

    // Make the back-off elapse, then run the relay as the worker would.
    await prisma.transactionalOutbox.update({
      where: { id: pending.id },
      data: { availableAt: new Date() },
    });
    const result = await relayOutbox();
    expect(result.processed).toBe(1);
    expect(await emailQueue().getDelayedCount()).toBe(3);
    expect((await prisma.transactionalOutbox.findFirstOrThrow()).status).toBe('PROCESSED');
  });

  it('admin queue dashboard requires an administrator', async () => {
    const anon = await request(app).get('/admin/queues');
    expect(anon.status).toBe(401);
    const nonAdmin = await request(app).get('/admin/queues').set('Cookie', auth.cookie);
    expect(nonAdmin.status).toBe(403);
    const admin = await createUser({ email: 'admin@example.com' });
    const adminAuth = await sessionFor(admin.id);
    const ok = await request(app).get('/admin/queues').set('Cookie', adminAuth.cookie);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('ReachInbox Queues');
  });

  it('logout destroys the session', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf);
    expect(res.status).toBe(204);
    const after = await request(app).get('/api/auth/me').set('Cookie', auth.cookie);
    expect(after.status).toBe(401);
  });
});
