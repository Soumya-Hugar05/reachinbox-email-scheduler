import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  SESSION_SECRET: 'x'.repeat(40),
  ENCRYPTION_KEY: 'ab'.repeat(32),
};

describe('environment validation', () => {
  it('applies documented defaults', () => {
    const env = parseEnv({ ...base });
    expect(env.PORT).toBe(4000);
    expect(env.WORKER_CONCURRENCY).toBe(5);
    expect(env.MIN_SEND_DELAY_MS).toBe(2000);
    expect(env.MAX_EMAILS_PER_HOUR_PER_SENDER).toBe(200);
    expect(env.RATE_LIMIT_WINDOW_MS).toBe(3_600_000);
    expect(env.SMTP_HOST).toBe('smtp.ethereal.email');
    expect(env.GOOGLE_CALLBACK_URL).toBe('http://localhost:4000/api/auth/google/callback');
    expect(env.SLACK_REDIRECT_URI).toBe('http://localhost:4000/api/integrations/slack/callback');
    expect(env.COOKIE_SECURE).toBe(false);
  });

  it('coerces numbers and booleans and parses ADMIN_EMAILS', () => {
    const env = parseEnv({
      ...base,
      WORKER_CONCURRENCY: '12',
      SMTP_SECURE: 'true',
      ADMIN_EMAILS: ' Admin@Example.com , ops@example.com,',
    });
    expect(env.WORKER_CONCURRENCY).toBe(12);
    expect(env.SMTP_SECURE).toBe(true);
    expect(env.ADMIN_EMAILS).toEqual(['admin@example.com', 'ops@example.com']);
  });

  it('secure cookies default on in production', () => {
    expect(parseEnv({ ...base, NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
  });

  it('treats blank optional credentials as unset', () => {
    const env = parseEnv({ ...base, GOOGLE_CLIENT_ID: '   ', SMTP_USER: '' });
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(env.SMTP_USER).toBeUndefined();
  });

  it.each([
    [{ DATABASE_URL: undefined }, 'DATABASE_URL'],
    [{ SESSION_SECRET: 'short' }, 'SESSION_SECRET'],
    [{ ENCRYPTION_KEY: 'not-hex' }, 'ENCRYPTION_KEY'],
    [{ WORKER_CONCURRENCY: '0' }, 'WORKER_CONCURRENCY'],
    [{ MAX_EMAILS_PER_HOUR_PER_SENDER: 'abc' }, 'MAX_EMAILS_PER_HOUR_PER_SENDER'],
    [{ FRONTEND_URL: 'not a url' }, 'FRONTEND_URL'],
  ])('rejects invalid config %j', (override, key) => {
    expect(() => parseEnv({ ...base, ...override } as NodeJS.ProcessEnv)).toThrow(key);
  });
});
