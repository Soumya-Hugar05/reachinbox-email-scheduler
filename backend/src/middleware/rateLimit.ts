import type { Request } from 'express';
import { rateLimit, type Options } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { sharedRedis } from '../config/redis.js';

function store(prefix: string): Options['store'] | undefined {
  // Tests use the in-memory store; everywhere else counters are shared via Redis
  // so the limit holds across API instances.
  if (env.NODE_ENV === 'test') return undefined;
  return new RedisStore({
    prefix: `${env.QUEUE_PREFIX}:api-rl:${prefix}:`,
    sendCommand: (command: string, ...args: string[]) =>
      sharedRedis().call(command, ...args) as Promise<RedisReply>,
  });
}

const keyGenerator = (req: Request) => req.auth?.user.id ?? req.ip ?? 'unknown';

const message = {
  error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please slow down.' },
};

export const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: env.API_RATE_LIMIT_PER_MINUTE,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator,
  store: store('api'),
  message,
  skip: (req) => req.path === '/health' || req.path === '/ready',
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => req.ip ?? 'unknown',
  store: store('auth'),
  message,
});

export const scheduleLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator,
  store: store('schedule'),
  message,
});
