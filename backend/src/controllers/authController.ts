import type { Request, Response } from 'express';
import { env, isGoogleConfigured, isSlackConfigured } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import { createGoogleAuthRequest, exchangeGoogleCode } from '../integrations/google/googleOAuth.js';
import { currentUser } from '../middleware/auth.js';
import {
  cookieOptions,
  createSession,
  destroySession,
  isAdmin,
  SESSION_COOKIE,
} from '../services/sessionService.js';
import { safeEqual, signPayload, verifyPayload } from '../utils/crypto.js';
import { AppError } from '../utils/errors.js';
import { oauthCallbackQuery } from '../validators/schemas.js';

const OAUTH_COOKIE = 'rib_oauth_google';
const OAUTH_COOKIE_PATH = '/api/auth/google';
const OAUTH_TTL_MS = 10 * 60_000;

function loginRedirect(res: Response, error: string): void {
  const url = new URL('/login', env.FRONTEND_URL);
  url.searchParams.set('error', error);
  res.redirect(303, url.toString());
}

/** Public client configuration: which integrations are enabled and the server limits. */
export function authConfig(_req: Request, res: Response): void {
  res.json({
    data: {
      googleConfigured: isGoogleConfigured(),
      slackConfigured: isSlackConfigured(),
      limits: {
        minSendDelayMs: env.MIN_SEND_DELAY_MS,
        maxEmailsPerHourPerSender: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
        maxRecipientsPerCampaign: env.MAX_RECIPIENTS_PER_CAMPAIGN,
        rateLimitWindowMs: env.RATE_LIMIT_WINDOW_MS,
      },
      defaultSenderAvailable: Boolean(env.SMTP_USER && env.SMTP_PASS),
    },
  });
}

export function startGoogleLogin(_req: Request, res: Response): void {
  if (!isGoogleConfigured()) return loginRedirect(res, 'google_not_configured');
  const authReq = createGoogleAuthRequest();
  // State, nonce and PKCE verifier are bound to this browser in a signed,
  // HttpOnly, short-lived cookie (protects against login CSRF).
  res.cookie(
    OAUTH_COOKIE,
    signPayload({ s: authReq.state, n: authReq.nonce, v: authReq.codeVerifier }, OAUTH_TTL_MS),
    { ...cookieOptions(OAUTH_TTL_MS), path: OAUTH_COOKIE_PATH },
  );
  res.redirect(302, authReq.url);
}

export async function googleCallback(req: Request, res: Response): Promise<void> {
  const query = oauthCallbackQuery.parse(req.query);
  const stored = verifyPayload<{ s: string; n: string; v: string }>(req.cookies?.[OAUTH_COOKIE]);
  res.clearCookie(OAUTH_COOKIE, { ...cookieOptions(), path: OAUTH_COOKIE_PATH });

  if (query.error)
    return loginRedirect(res, query.error === 'access_denied' ? 'access_denied' : 'oauth_failed');
  if (!stored || !query.state || !safeEqual(stored.s, query.state))
    return loginRedirect(res, 'invalid_state');
  if (!query.code) return loginRedirect(res, 'oauth_failed');

  try {
    const profile = await exchangeGoogleCode(query.code, stored.v, stored.n);
    const user = await prisma.user.upsert({
      where: { googleId: profile.googleId },
      create: profile,
      update: { email: profile.email, name: profile.name, avatarUrl: profile.avatarUrl },
    });
    // Always issue a fresh session (prevents session fixation).
    await destroySession(req.cookies?.[SESSION_COOKIE]);
    const { token } = await createSession(user.id, {
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });
    res.cookie(SESSION_COOKIE, token, cookieOptions(env.SESSION_TTL_HOURS * 3600 * 1000));
    logger.info({ userId: user.id }, 'user signed in');
    res.redirect(303, new URL('/', env.FRONTEND_URL).toString());
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'google oauth callback failed');
    loginRedirect(
      res,
      err instanceof AppError && err.code === 'EMAIL_NOT_VERIFIED'
        ? 'email_not_verified'
        : 'oauth_failed',
    );
  }
}

export function me(req: Request, res: Response): void {
  const user = currentUser(req);
  res.json({
    data: {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
        isAdmin: isAdmin(user),
      },
      csrfToken: req.auth!.session.csrfToken,
    },
  });
}

export async function logout(req: Request, res: Response): Promise<void> {
  await destroySession(req.cookies?.[SESSION_COOKIE]);
  res.clearCookie(SESSION_COOKIE, cookieOptions());
  res.status(204).end();
}
