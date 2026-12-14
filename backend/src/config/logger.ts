import pino from 'pino';
import { env } from './env.js';

// Paths that must never reach log output.
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.smtpPass',
  '*.smtpPassEnc',
  '*.pass',
  '*.accessToken',
  '*.access_token',
  '*.webhookUrl',
  '*.webhookUrlEnc',
  '*.accessTokenEnc',
  '*.client_secret',
  '*.code',
  '*.body',
  'auth.pass',
];

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  base: { service: process.env.SERVICE_NAME ?? 'reachinbox' },
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(env.NODE_ENV === 'development'
    ? { transport: { target: 'pino-pretty', options: { colorize: true, singleLine: true } } }
    : {}),
});

export type Logger = typeof logger;
