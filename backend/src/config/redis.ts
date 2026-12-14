import { Redis, type RedisOptions } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Creates a new Redis connection. BullMQ workers need
 * `maxRetriesPerRequest: null` so blocking commands survive reconnects.
 */
export function createRedis(name: string, overrides: RedisOptions = {}): Redis {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectionName: `reachinbox:${name}`,
    retryStrategy: (times) => Math.min(times * 200, 5000),
    ...overrides,
  });
  client.on('error', (err) => logger.warn({ err: err.message, redis: name }, 'redis error'));
  return client;
}

let shared: Redis | undefined;

/** Lazily created connection shared by queue producers, rate limiter and API. */
export function sharedRedis(): Redis {
  shared ??= createRedis('shared');
  return shared;
}

export async function closeSharedRedis(): Promise<void> {
  if (shared) {
    await shared.quit().catch(() => shared?.disconnect());
    shared = undefined;
  }
}
