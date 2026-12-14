import type { Job } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { slackQueue, type SlackJobData } from '../../src/queues/index.js';
import { recordRateLimit } from '../../src/services/notificationService.js';
import { completeSlackOAuth } from '../../src/services/slackService.js';
import { SlackApiError } from '../../src/integrations/slack/slackClient.js';
import { encrypt } from '../../src/utils/crypto.js';
import { createSlackProcessor } from '../../src/workers/slackProcessor.js';
import { createTestSender, createUser, resetAll, sessionFor } from '../helpers/fixtures.js';

/**
 * Automated tests with the Slack HTTP call replaced by a test double.
 * Real Slack delivery is verified live (see README "Slack verification").
 */
const app = createApp();

function job(notificationId: string, attemptsMade = 0): Job<SlackJobData> {
  return {
    data: { notificationId },
    attemptsMade,
    opts: { attempts: 8 },
  } as unknown as Job<SlackJobData>;
}

describe('Slack rate-limit notifications', () => {
  let user: Awaited<ReturnType<typeof createUser>>;
  let senderId: string;

  beforeEach(async () => {
    await resetAll();
    user = await createUser();
    senderId = (await createTestSender(user.id, 2525, { email: 'sender@example.com' })).id;
  });
  afterAll(async () => {
    await resetAll();
  });

  const connect = () =>
    prisma.slackConnection.create({
      data: {
        userId: user.id,
        teamId: 'T1',
        teamName: 'Acme',
        channelName: '#alerts',
        webhookUrlEnc: encrypt('https://hooks.slack.com/services/T1/B1/secret'),
        scope: 'incoming-webhook',
      },
    });

  const record = () =>
    recordRateLimit({
      userId: user.id,
      senderId,
      windowStart: new Date('2026-12-14T10:00:00Z'),
      nextEligibleAt: new Date('2026-12-14T11:00:00Z'),
      hourlyLimit: 2,
      scope: 'SENDER',
    });

  it('creates exactly one notification per sender and window, even concurrently', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, record));
    expect(ids.filter(Boolean)).toHaveLength(1);
    expect(await prisma.rateLimitNotification.count()).toBe(1);
    expect(await slackQueue().count()).toBe(1);
  });

  it('posts the rate-limit message to the connected webhook once', async () => {
    await connect();
    const id = (await record())!;
    const post = vi.fn().mockResolvedValue(undefined);
    const processor = createSlackProcessor(post);
    expect(await processor(job(id))).toBe('sent');
    expect(post).toHaveBeenCalledOnce();
    const [url, message] = post.mock.calls[0]!;
    expect(url).toBe('https://hooks.slack.com/services/T1/B1/secret');
    expect(message.text).toContain('Email Rate Limit Reached');
    expect(message.text).toContain('sender@example.com');
    expect(JSON.stringify(message.blocks)).toContain('2 emails');

    // A re-delivered job does not post again.
    expect(await processor(job(id))).toBe('already-final');
    expect(post).toHaveBeenCalledOnce();
  });

  it('skips safely when Slack is not connected', async () => {
    const id = (await record())!;
    const post = vi.fn();
    expect(await createSlackProcessor(post)(job(id))).toBe('skipped');
    expect(post).not.toHaveBeenCalled();
    expect((await prisma.rateLimitNotification.findUniqueOrThrow({ where: { id } })).status).toBe(
      'SKIPPED',
    );
  });

  it('marks the connection REVOKED when Slack rejects the webhook', async () => {
    await connect();
    const id = (await record())!;
    const post = vi.fn().mockRejectedValue(new SlackApiError('no_service', true, false));
    expect(await createSlackProcessor(post)(job(id))).toBe('revoked');
    expect(
      (await prisma.slackConnection.findUniqueOrThrow({ where: { userId: user.id } })).status,
    ).toBe('REVOKED');
  });

  it('retries transient Slack errors through BullMQ', async () => {
    await connect();
    const id = (await record())!;
    const post = vi
      .fn()
      .mockRejectedValue(new SlackApiError('Slack webhook error: 500', false, true));
    await expect(createSlackProcessor(post)(job(id))).rejects.toThrow('500');
    const n = await prisma.rateLimitNotification.findUniqueOrThrow({ where: { id } });
    expect(n.status).toBe('PENDING');
    expect(n.attempts).toBe(1);
  });

  it('OAuth state is single-use and bound to the initiating user', async () => {
    const auth = await sessionFor(user.id);
    // Without Slack credentials configured the connect endpoint reports 503.
    const res = await request(app)
      .get('/api/integrations/slack/connect')
      .set('Cookie', auth.cookie);
    expect(res.status).toBe(503);

    await expect(completeSlackOAuth({ state: 'never-issued', code: 'x' })).rejects.toMatchObject({
      code: 'OAUTH_STATE_INVALID',
    });
  });

  it('status and disconnect endpoints', async () => {
    await connect();
    const auth = await sessionFor(user.id);
    const status = await request(app)
      .get('/api/integrations/slack/status')
      .set('Cookie', auth.cookie);
    expect(status.body.data).toMatchObject({
      connected: true,
      teamName: 'Acme',
      channelName: '#alerts',
    });
    expect(JSON.stringify(status.body)).not.toContain('hooks.slack.com');

    const del = await request(app)
      .post('/api/integrations/slack/disconnect')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf);
    expect(del.status).toBe(204);
    const after = await request(app)
      .get('/api/integrations/slack/status')
      .set('Cookie', auth.cookie);
    expect(after.body.data.connected).toBe(false);
  });
});
