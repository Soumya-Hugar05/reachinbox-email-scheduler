import { SMTPServer } from 'smtp-server';
import type { AddressInfo } from 'node:net';

/**
 * Local SMTP test double (smtp-server). Used ONLY to exercise failure
 * handling deterministically (4xx, 5xx, connection drops). Real delivery is
 * verified separately against Ethereal in tests/live.
 */
export type SmtpBehaviour = 'accept' | 'transient' | 'permanent' | 'drop-after-data' | 'auth-fail';

export interface ReceivedMessage {
  to: string[];
  from: string;
  at: number;
  raw: string;
}

export class TestSmtpServer {
  received: ReceivedMessage[] = [];
  behaviour: SmtpBehaviour = 'accept';
  /** Behaviour for the next N messages, then falls back to `behaviour`. */
  queue: SmtpBehaviour[] = [];
  private server: SMTPServer;
  private hung: Array<() => void> = [];
  port = 0;

  constructor() {
    this.server = new SMTPServer({
      authOptional: false,
      disabledCommands: ['STARTTLS'],
      logger: false,
      closeTimeout: 500,
      onAuth: (auth, _session, cb) => {
        if (this.behaviour === 'auth-fail' || auth.password !== 'test-pass') {
          const err = new Error('Invalid credentials') as Error & { responseCode: number };
          err.responseCode = 535;
          return cb(err);
        }
        cb(null, { user: auth.username });
      },
      onData: (stream, session, cb) => {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          const mode = this.queue.shift() ?? this.behaviour;
          if (mode === 'transient') {
            const err = new Error('Temporary failure, try again later') as Error & {
              responseCode: number;
            };
            err.responseCode = 451;
            return cb(err);
          }
          if (mode === 'permanent') {
            const err = new Error('Mailbox unavailable') as Error & { responseCode: number };
            err.responseCode = 550;
            return cb(err);
          }
          const msg: ReceivedMessage = {
            to: session.envelope.rcptTo.map((r) => r.address.toLowerCase()),
            from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
            at: Date.now(),
            raw: Buffer.concat(chunks).toString('utf8'),
          };
          if (mode === 'drop-after-data') {
            // The server received the full message but its final reply never
            // reaches the client (it times out after DATA): the ambiguous window.
            this.received.push(msg);
            this.hung.push(() => cb());
            return;
          }
          this.received.push(msg);
          cb();
        });
      },
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.hung.splice(0).forEach((f) => f());
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    this.received = [];
    this.behaviour = 'accept';
    this.queue = [];
  }

  recipients(): string[] {
    return this.received.flatMap((m) => m.to);
  }
}
