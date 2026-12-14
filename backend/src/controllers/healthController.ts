import type { Request, Response } from 'express';
import { prisma } from '../config/prisma.js';
import { sharedRedis } from '../config/redis.js';
import { pingEs } from '../integrations/elasticsearch/emailIndex.js';

/** Liveness: the process is up. */
export function health(_req: Request, res: Response): void {
  res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
}

async function check(fn: () => Promise<unknown>): Promise<'up' | 'down'> {
  try {
    await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
    ]);
    return 'up';
  } catch {
    return 'down';
  }
}

/**
 * Readiness: PostgreSQL and Redis are required. Elasticsearch is reported but
 * does not make the API unready, because scheduling must keep working without it.
 */
export async function ready(_req: Request, res: Response): Promise<void> {
  const [postgres, redis, elasticsearch] = await Promise.all([
    check(() => prisma.$queryRaw`SELECT 1`),
    check(() => sharedRedis().ping()),
    check(async () => {
      if (!(await pingEs())) throw new Error('down');
    }),
  ]);
  const ok = postgres === 'up' && redis === 'up';
  res
    .status(ok ? 200 : 503)
    .json({ status: ok ? 'ready' : 'not_ready', checks: { postgres, redis, elasticsearch } });
}
