import type { Session, User } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { randomToken, sha256 } from '../utils/crypto.js';

export const SESSION_COOKIE = 'rib_session';

/**
 * Opaque server-side sessions. The browser holds a random 256-bit token in an
 * HttpOnly cookie; the database stores only its SHA-256 hash, so a database
 * leak does not expose usable session tokens.
 */
export async function createSession(
  userId: string,
  meta: { userAgent?: string; ip?: string },
): Promise<{ token: string; session: Session }> {
  const token = randomToken(32);
  const session = await prisma.session.create({
    data: {
      tokenHash: sha256(token),
      csrfToken: randomToken(24),
      userId,
      expiresAt: new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000),
      userAgent: meta.userAgent?.slice(0, 500),
      ipAddress: meta.ip?.slice(0, 64),
    },
  });
  return { token, session };
}

export async function resolveSession(
  token: string | undefined,
): Promise<{ user: User; session: Session } | null> {
  if (!token || token.length > 200) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }
  // Touch at most every 5 minutes to avoid a write per request.
  if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
    await prisma.session
      .update({ where: { id: session.id }, data: { lastSeenAt: new Date() } })
      .catch(() => undefined);
  }
  const { user, ...rest } = session;
  return { user, session: rest };
}

export async function destroySession(token: string | undefined): Promise<void> {
  if (!token) return;
  await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
}

export function cookieOptions(maxAgeMs?: number) {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax' as const,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function isAdmin(user: Pick<User, 'email'>): boolean {
  return env.ADMIN_EMAILS.includes(user.email.toLowerCase());
}
