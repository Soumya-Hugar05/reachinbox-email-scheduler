import type { Request, Response } from 'express';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { currentUser } from '../middleware/auth.js';
import {
  completeSlackOAuth,
  disconnectSlack,
  sendSlackTest,
  slackConnectUrl,
  slackStatus,
} from '../services/slackService.js';
import { AppError } from '../utils/errors.js';
import { oauthCallbackQuery } from '../validators/schemas.js';

function backToDashboard(res: Response, result: string): void {
  const url = new URL('/settings', env.FRONTEND_URL);
  url.searchParams.set('slack', result);
  res.redirect(303, url.toString());
}

/** Browser navigation target: redirects to Slack's consent screen. */
export async function connect(req: Request, res: Response): Promise<void> {
  res.redirect(302, await slackConnectUrl(currentUser(req).id));
}

export async function callback(req: Request, res: Response): Promise<void> {
  const query = oauthCallbackQuery.parse(req.query);
  try {
    await completeSlackOAuth({ ...query, sessionUserId: req.auth?.user.id });
    backToDashboard(res, 'connected');
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'slack oauth callback failed');
    const code = err instanceof AppError ? err.code.toLowerCase() : 'oauth_failed';
    backToDashboard(res, code === 'oauth_denied' ? 'denied' : 'error');
  }
}

export async function status(req: Request, res: Response): Promise<void> {
  res.json({ data: await slackStatus(currentUser(req).id) });
}

export async function disconnect(req: Request, res: Response): Promise<void> {
  await disconnectSlack(currentUser(req).id);
  res.status(204).end();
}

export async function test(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  await sendSlackTest(user.id, user.name);
  res.json({ data: { delivered: true } });
}
