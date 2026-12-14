import { createHash } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env.js';
import { randomToken } from '../../utils/crypto.js';
import { AppError } from '../../utils/errors.js';

export interface GoogleProfile {
  googleId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface GoogleAuthRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

function client(): OAuth2Client {
  return new OAuth2Client({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_CALLBACK_URL,
  });
}

/** Authorization Code flow with PKCE (S256), state and nonce. */
export function createGoogleAuthRequest(): GoogleAuthRequest {
  const state = randomToken(24);
  const nonce = randomToken(24);
  const codeVerifier = randomToken(48);
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: env.GOOGLE_CALLBACK_URL,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    access_type: 'online',
    include_granted_scopes: 'true',
  }).toString();
  return { url: url.toString(), state, nonce, codeVerifier };
}

/** Exchanges the code and verifies the ID token signature, audience, issuer, expiry and nonce. */
export async function exchangeGoogleCode(
  code: string,
  codeVerifier: string,
  nonce: string,
): Promise<GoogleProfile> {
  const c = client();
  const { tokens } = await c.getToken({
    code,
    codeVerifier,
    redirect_uri: env.GOOGLE_CALLBACK_URL,
  });
  if (!tokens.id_token)
    throw new AppError(401, 'OAUTH_FAILED', 'Google did not return an ID token');
  const ticket = await c.verifyIdToken({
    idToken: tokens.id_token,
    audience: env.GOOGLE_CLIENT_ID ?? '',
  });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email)
    throw new AppError(401, 'OAUTH_FAILED', 'Google profile is incomplete');
  if (payload.nonce !== nonce) throw new AppError(401, 'OAUTH_FAILED', 'OAuth nonce mismatch');
  if (!payload.email_verified)
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Your Google email address is not verified');
  return {
    googleId: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name ?? payload.email,
    avatarUrl: payload.picture ?? null,
  };
}
