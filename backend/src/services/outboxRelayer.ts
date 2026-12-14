import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { OUTBOX_CHANNEL, relayOutbox } from './outbox.js';

/**
 * Event-driven outbox relay (no cron, no polling loop).
 *
 * It is triggered by:
 *  - PostgreSQL LISTEN/NOTIFY: the scheduling transaction issues pg_notify,
 *    delivered only on commit;
 *  - process start-up (recovers rows left by a crash or a Redis outage);
 *  - Redis becoming ready again after a disconnect (see worker.ts);
 *  - a single back-off timer while failed rows are waiting to be retried.
 *
 * Runs are coalesced: a trigger during a run causes exactly one re-run.
 */
export class OutboxRelayer {
  private client: pg.Client | null = null;
  private running = false;
  private rerun = false;
  private retryTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private reconnectAttempts = 0;

  async start(): Promise<void> {
    this.stopped = false;
    await this.listen();
    this.trigger('startup');
  }

  private async listen(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({
      connectionString: env.DATABASE_URL.replace(/\?schema=\w+$/, ''),
    });
    client.on('notification', () => this.trigger('notify'));
    client.on('error', (err) => {
      logger.warn({ err: err.message }, 'outbox listener connection error');
      this.scheduleReconnect();
    });
    client.on('end', () => this.scheduleReconnect());
    try {
      await client.connect();
      await client.query(`LISTEN ${OUTBOX_CHANNEL}`);
      this.client = client;
      this.reconnectAttempts = 0;
      logger.info('outbox listener connected');
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'outbox listener failed to connect');
      await client.end().catch(() => undefined);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.client = null;
    const delay = Math.min(30_000, 1000 * 2 ** this.reconnectAttempts++);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Rows written while disconnected are found by the run after reconnecting.
      void this.listen().then(() => this.trigger('reconnect'));
    }, delay);
  }

  trigger(reason: string): void {
    if (this.stopped) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = true;
    void this.run(reason);
  }

  private async run(reason: string): Promise<void> {
    try {
      do {
        this.rerun = false;
        const res = await relayOutbox();
        if (res.processed || res.failed) {
          logger.info({ reason, ...res }, 'outbox relay run');
        }
        this.armRetry(res.nextRetryAt);
      } while (this.rerun && !this.stopped);
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'outbox relay run failed');
      this.armRetry(new Date(Date.now() + 5000));
    } finally {
      this.running = false;
    }
  }

  private armRetry(at: Date | null): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!at || this.stopped) return;
    const delay = Math.max(250, at.getTime() - Date.now());
    this.retryTimer = setTimeout(() => this.trigger('retry'), delay);
    this.retryTimer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const c = this.client;
    this.client = null;
    if (c) {
      c.removeAllListeners('end');
      await c.end().catch(() => undefined);
    }
    while (this.running) await new Promise((r) => setTimeout(r, 50));
  }
}
