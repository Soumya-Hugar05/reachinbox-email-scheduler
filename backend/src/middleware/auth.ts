import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { isAdmin, resolveSession, SESSION_COOKIE } from '../services/sessionService.js';
import { safeEqual } from '../utils/crypto.js';
import { forbidden, unauthorized } from '../utils/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Loads the session if present; never rejects. */
export async function loadSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    const auth = await resolveSession(token);
    if (auth) req.auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(unauthorized());
  next();
}

/**
 * CSRF protection for state-changing requests: the client must echo the
 * per-session CSRF token (returned by GET /api/auth/me) in X-CSRF-Token.
 * A cross-site page can neither read that token nor set custom headers
 * without a CORS pre-flight, which our CORS policy rejects.
 */
export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.get('origin');
  if (
    origin &&
    origin !== new URL(env.FRONTEND_URL).origin &&
    origin !== new URL(env.API_PUBLIC_URL).origin
  ) {
    return next(forbidden('Cross-origin request rejected'));
  }
  const header = req.get('x-csrf-token');
  if (!req.auth || !header || !safeEqual(header, req.auth.session.csrfToken)) {
    return next(forbidden('Invalid or missing CSRF token'));
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(unauthorized());
  if (!isAdmin(req.auth.user)) return next(forbidden('Administrator access required'));
  next();
}

/** Typed accessor for handlers mounted behind requireAuth. */
export function currentUser(req: Request) {
  if (!req.auth) throw unauthorized();
  return req.auth.user;
}
