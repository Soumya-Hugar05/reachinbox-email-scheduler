import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { EmailDocument } from '../../src/integrations/elasticsearch/emailIndex.js';
import { prisma } from '../../src/config/prisma.js';
import {
  EMAIL_INDEX,
  ensureEmailIndex,
  esClient,
} from '../../src/integrations/elasticsearch/emailIndex.js';
import { scheduleCampaign } from '../../src/services/scheduleService.js';
import { countDirty, syncAllDirty } from '../../src/services/searchSync.js';
import {
  createTestSender,
  createUser,
  resetAll,
  resetSearch,
  sessionFor,
} from '../helpers/fixtures.js';

const app = createApp();

async function refresh() {
  await esClient().indices.refresh({ index: EMAIL_INDEX });
}

describe('Elasticsearch indexing and search', () => {
  let userA: Awaited<ReturnType<typeof createUser>>;
  let userB: Awaited<ReturnType<typeof createUser>>;
  let authA: { cookie: string; csrf: string };

  beforeAll(async () => {
    await resetAll();
  });
  beforeEach(async () => {
    await resetAll();
    await resetSearch();
    await ensureEmailIndex();
    userA = await createUser();
    userB = await createUser();
    authA = await sessionFor(userA.id);
    const senderA = await createTestSender(userA.id, 2525, { email: 'alice@sender.io' });
    const senderB = await createTestSender(userB.id, 2525, { email: 'bob@sender.io' });

    await scheduleCampaign(
      userA.id,
      {
        senderId: senderA.id,
        subject: 'Quarterly invoice reminder',
        body: 'Your invoice for the winter quarter is attached.',
        recipients: ['jane.doe@acme.io', 'john@globex.com'],
        startAt: new Date(Date.now() + 3600_000).toISOString(),
        delayMs: 0,
        hourlyLimit: 100,
      },
      'search-a-1',
    );
    await scheduleCampaign(
      userA.id,
      {
        senderId: senderA.id,
        subject: 'Product launch',
        body: 'Meet the new dashboard.',
        recipients: ['mary@initech.com'],
        startAt: new Date(Date.now() + 7200_000).toISOString(),
        delayMs: 0,
        hourlyLimit: 100,
      },
      'search-a-2',
    );
    await scheduleCampaign(
      userB.id,
      {
        senderId: senderB.id,
        subject: 'Quarterly invoice reminder',
        body: 'Private to user B.',
        recipients: ['jane.doe@acme.io'],
        startAt: new Date(Date.now() + 3600_000).toISOString(),
        delayMs: 0,
        hourlyLimit: 100,
      },
      'search-b-1',
    );
    await syncAllDirty();
    await refresh();
  });
  afterAll(async () => {
    await resetAll();
    await resetSearch();
  });

  const search = (qs: string) =>
    request(app).get(`/api/emails/search?${qs}`).set('Cookie', authA.cookie);

  it('indexes every scheduled email with deterministic ids and clears the dirty marker', async () => {
    expect(await countDirty()).toBe(0);
    const email = await prisma.scheduledEmail.findFirstOrThrow({
      where: { recipient: 'mary@initech.com' },
    });
    const doc = await esClient().get({ index: EMAIL_INDEX, id: email.id });
    expect(doc._source).toMatchObject({
      emailId: email.id,
      userId: userA.id,
      status: 'SCHEDULED',
      subject: 'Product launch',
    });
    expect(doc._version).toBe(email.version);
  });

  it('full-text search by subject, body and recipient', async () => {
    const bySubject = await search('q=invoice');
    expect(bySubject.status).toBe(200);
    expect(bySubject.body.data.map((d: { recipient: string }) => d.recipient).sort()).toEqual([
      'jane.doe@acme.io',
      'john@globex.com',
    ]);

    const byBody = await search('q=dashboard');
    expect(byBody.body.data).toHaveLength(1);
    expect(byBody.body.data[0].recipient).toBe('mary@initech.com');

    const byRecipientPart = await search('q=globex');
    expect(byRecipientPart.body.data.map((d: { recipient: string }) => d.recipient)).toEqual([
      'john@globex.com',
    ]);

    const byPrefix = await search('q=jane.d');
    expect(byPrefix.body.data[0].recipient).toBe('jane.doe@acme.io');
  });

  it("never returns another user's documents", async () => {
    const res = await search('q=private');
    expect(res.body.data).toHaveLength(0);
    const all = await search('q=invoice');
    expect(all.body.meta.total).toBe(2);
  });

  it('filters by status, date range and paginates', async () => {
    const sentNone = await search('view=sent');
    expect(sentNone.body.meta.total).toBe(0);

    const from = new Date(Date.now() + 5400_000).toISOString();
    const dated = await search(`from=${encodeURIComponent(from)}&dateField=scheduledAt`);
    expect(dated.body.data.map((d: { recipient: string }) => d.recipient)).toEqual([
      'mary@initech.com',
    ]);

    const page1 = await search('pageSize=2&page=1');
    const page2 = await search('pageSize=2&page=2');
    expect(page1.body.meta).toMatchObject({ total: 3, totalPages: 2 });
    expect(page1.body.data).toHaveLength(2);
    expect(page2.body.data).toHaveLength(1);

    const bad = await search('status=NOPE');
    expect(bad.status).toBe(400);
  });

  it('status changes update the document; stale writes never regress it (external versioning)', async () => {
    const email = await prisma.scheduledEmail.findFirstOrThrow({
      where: { recipient: 'mary@initech.com' },
    });
    await prisma.scheduledEmail.update({
      where: { id: email.id },
      data: { status: 'SENT', sentAt: new Date(), version: { increment: 2 } },
    });
    await syncAllDirty();
    await refresh();
    const sent = await search('view=sent');
    expect(sent.body.data.map((d: { id: string }) => d.id)).toEqual([email.id]);

    // A stale document with an older version is rejected by Elasticsearch.
    const { bulkIndexEmails } = await import('../../src/integrations/elasticsearch/emailIndex.js');
    const stale = await esClient().get<Record<string, unknown>>({
      index: EMAIL_INDEX,
      id: email.id,
    });
    await bulkIndexEmails([
      { version: email.version, doc: { ...(stale._source as EmailDocument), status: 'SCHEDULED' } },
    ]);
    await refresh();
    const after = await esClient().get<{ status: string }>({ index: EMAIL_INDEX, id: email.id });
    expect(after._source!.status).toBe('SENT');
  });

  it('keeps rows dirty while Elasticsearch is unavailable and syncs them later', async () => {
    await resetSearch();
    const email = await prisma.scheduledEmail.findFirstOrThrow({
      where: { recipient: 'john@globex.com' },
    });
    await prisma.scheduledEmail.update({
      where: { id: email.id },
      data: { status: 'FAILED', version: { increment: 1 } },
    });
    // Index missing + strict index creation disabled simulates an outage for the write path:
    await esClient().indices.create({
      index: EMAIL_INDEX,
      settings: { 'index.blocks.write': true },
    });
    await expect(syncAllDirty()).rejects.toThrow();
    expect(await countDirty()).toBeGreaterThan(0);

    await resetSearch();
    await ensureEmailIndex();
    await syncAllDirty();
    expect(await countDirty()).toBe(0);
  });
});
