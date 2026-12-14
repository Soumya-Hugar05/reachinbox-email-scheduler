import { createServer } from 'node:http';
import { env, isGoogleConfigured, isSlackConfigured } from './config/env.js';
import { logger } from './config/logger.js';
import { prisma } from './config/prisma.js';
import { closeSharedRedis } from './config/redis.js';
import { createApp } from './app.js';
import { closeEs, ensureEmailIndex } from './integrations/elasticsearch/emailIndex.js';
import { closeQueues } from './queues/index.js';

async function main(): Promise<void> {
  await prisma.$connect();
  await ensureEmailIndex().catch((err: Error) =>
    logger.warn(
      { err: err.message },
      'elasticsearch unavailable at start-up; search will be degraded',
    ),
  );
  if (!isGoogleConfigured())
    logger.warn('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set: sign-in is disabled');
  if (!isSlackConfigured())
    logger.warn('SLACK_CLIENT_ID / SLACK_CLIENT_SECRET not set: Slack connect is disabled');
  if (env.ADMIN_EMAILS.length === 0)
    logger.warn('ADMIN_EMAILS is empty: nobody can open /admin/queues');

  const server = createServer(createApp());
  server.keepAliveTimeout = 65_000;
  server.listen(env.PORT, () => logger.info({ port: env.PORT }, 'api listening'));

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'api shutting down');
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    server.close(async () => {
      await closeQueues().catch(() => undefined);
      await closeSharedRedis();
      await closeEs().catch(() => undefined);
      await prisma.$disconnect();
      logger.info('api stopped');
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err: (err as Error).message }, 'api failed to start');
  process.exit(1);
});
