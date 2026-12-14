import { env, isSlackConfigured } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { sharedRedis } from '../config/redis.js';
import {
  buildSlackAuthorizeUrl,
  exchangeSlackCode,
  postToWebhook,
  revokeSlackToken,
  SlackApiError,
} from '../integrations/slack/slackClient.js';
import { decrypt, encrypt, randomToken } from '../utils/crypto.js';
import { AppError, conflict, serviceUnavailable } from '../utils/errors.js';

const STATE_TTL_SECONDS = 600;
const stateKey = (state: string) => `${env.QUEUE_PREFIX}:oauth:slack:${state}`;

/**
 * Starts Slack OAuth. The state is a single-use random value stored in Redis
 * and bound to the initiating user. It is validated server-side, so the
 * callback also works when Slack redirects through an HTTPS tunnel on a
 * different host (where the dashboard's session cookie is not sent).
 */
export async function slackConnectUrl(userId: string): Promise<string> {
  if (!isSlackConfigured()) {
    throw serviceUnavailable(
      'Slack is not configured on the server (SLACK_CLIENT_ID / SLACK_CLIENT_SECRET).',
    );
  }
  const state = randomToken(24);
  await sharedRedis().set(stateKey(state), userId, 'EX', STATE_TTL_SECONDS);
  return buildSlackAuthorizeUrl(state);
}

export async function completeSlackOAuth(params: {
  code?: string;
  state?: string;
  error?: string;
  sessionUserId?: string;
}): Promise<void> {
  if (!params.state) throw new AppError(400, 'OAUTH_STATE_INVALID', 'Missing OAuth state');
  // GETDEL makes the state single-use even under concurrent callbacks.
  const userId = await sharedRedis().getdel(stateKey(params.state));
  if (!userId)
    throw new AppError(
      400,
      'OAUTH_STATE_INVALID',
      'The Slack authorisation link expired or was already used',
    );
  if (params.sessionUserId && params.sessionUserId !== userId) {
    throw new AppError(
      403,
      'OAUTH_STATE_INVALID',
      'Slack authorisation was started by a different user',
    );
  }
  if (params.error)
    throw new AppError(400, 'OAUTH_DENIED', `Slack authorisation was cancelled (${params.error})`);
  if (!params.code) throw new AppError(400, 'OAUTH_FAILED', 'Missing authorisation code');

  const result = await exchangeSlackCode(params.code);
  const data = {
    teamId: result.teamId,
    teamName: result.teamName,
    channelId: result.channelId,
    channelName: result.channelName,
    configurationUrl: result.configurationUrl,
    webhookUrlEnc: encrypt(result.webhookUrl),
    accessTokenEnc: result.accessToken ? encrypt(result.accessToken) : null,
    scope: result.scope,
    status: 'ACTIVE' as const,
    lastError: null,
    revokedAt: null,
    connectedAt: new Date(),
  };
  // Upsert = reconnect: the worker reads the connection at delivery time, so
  // notifications resume immediately without any restart.
  await prisma.slackConnection.upsert({
    where: { userId },
    create: { ...data, userId },
    update: data,
  });
  logger.info({ userId, teamId: result.teamId }, 'slack connected');
}

export async function slackStatus(userId: string) {
  const conn = await prisma.slackConnection.findUnique({ where: { userId } });
  const lastNotification = await prisma.rateLimitNotification.findFirst({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { status: true, createdAt: true, sentAt: true, lastError: true },
  });
  return {
    configured: isSlackConfigured(),
    connected: conn?.status === 'ACTIVE',
    status: conn?.status ?? 'NOT_CONNECTED',
    teamName: conn?.teamName ?? null,
    channelName: conn?.channelName ?? null,
    configurationUrl: conn?.configurationUrl ?? null,
    connectedAt: conn?.connectedAt ?? null,
    lastError: conn?.lastError ?? null,
    lastNotification,
  };
}

export async function disconnectSlack(userId: string): Promise<void> {
  const conn = await prisma.slackConnection.findUnique({ where: { userId } });
  if (!conn) return;
  if (conn.accessTokenEnc) {
    try {
      await revokeSlackToken(decrypt(conn.accessTokenEnc));
    } catch {
      // Best effort; the local credential is removed regardless.
    }
  }
  await prisma.slackConnection.delete({ where: { id: conn.id } });
  logger.info({ userId }, 'slack disconnected');
}

export async function sendSlackTest(userId: string, userName: string): Promise<void> {
  const conn = await prisma.slackConnection.findUnique({ where: { userId } });
  if (!conn || conn.status !== 'ACTIVE') throw conflict('Slack is not connected');
  try {
    await postToWebhook(decrypt(conn.webhookUrlEnc), {
      text: `ReachInbox test notification for ${userName}. Rate-limit alerts will be posted to this channel.`,
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: 'ReachInbox is connected' } },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `Test notification requested by *${userName}*. Hourly rate-limit alerts will be posted to *${conn.channelName}*.`,
          },
        },
      ],
    });
    await prisma.slackConnection.update({ where: { id: conn.id }, data: { lastError: null } });
  } catch (err) {
    const message = (err as Error).message;
    if (err instanceof SlackApiError && err.revoked) {
      await prisma.slackConnection.update({
        where: { id: conn.id },
        data: { status: 'REVOKED', revokedAt: new Date(), lastError: message },
      });
      throw conflict('Slack access was revoked. Please reconnect Slack.');
    }
    await prisma.slackConnection.update({
      where: { id: conn.id },
      data: { lastError: message.slice(0, 500) },
    });
    throw new AppError(
      502,
      'SLACK_ERROR',
      'Slack did not accept the test message. Please try again.',
    );
  }
}
