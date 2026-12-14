import { Readable } from 'node:stream';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import SMTPConnection from 'nodemailer/lib/smtp-connection/index.js';
import { env } from '../../config/env.js';

export interface SmtpCredentials {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

export interface OutgoingMessage {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string;
  headers?: Record<string, string>;
}

export interface SendResult {
  messageId: string;
  response: string;
  previewUrl: string | null;
}

export type SmtpFailureKind = 'TRANSIENT' | 'PERMANENT' | 'AMBIGUOUS';

export class SmtpSendError extends Error {
  constructor(
    public readonly kind: SmtpFailureKind,
    public readonly code: string,
    message: string,
    public readonly responseCode?: number,
  ) {
    super(message);
    this.name = 'SmtpSendError';
  }
}

interface NodemailerError extends Error {
  code?: string;
  command?: string;
  responseCode?: number;
  response?: string;
}

/**
 * Classifies an SMTP failure.
 *  - PERMANENT: 5xx replies, authentication or envelope errors.
 *  - TRANSIENT: 4xx replies, or any failure before the message body started
 *    flowing (nothing can have been accepted).
 *  - AMBIGUOUS: the connection failed after the body started flowing and no
 *    reply was received. The server may have accepted the message, so it must
 *    not be retried automatically.
 *
 * `dataStarted` is measured exactly (see sendMail); when it is unknown the
 * classification falls back to the reported SMTP command.
 */
export function classifySmtpError(err: unknown, dataStarted?: boolean): SmtpSendError {
  const e = err as NodemailerError;
  const code = e.code ?? 'UNKNOWN';
  const message = (e.response ?? e.message ?? 'SMTP error').slice(0, 500);
  const responseCode = e.responseCode;

  // An explicit reply from the server is authoritative, at any stage.
  if (typeof responseCode === 'number') {
    if (responseCode >= 500) {
      const prefix = code === 'EAUTH' ? 'Authentication failed: ' : '';
      return new SmtpSendError('PERMANENT', code, `${prefix}${message}`, responseCode);
    }
    if (responseCode >= 400) return new SmtpSendError('TRANSIENT', code, message, responseCode);
  }
  if (dataStarted === true) {
    return new SmtpSendError(
      'AMBIGUOUS',
      code,
      `Connection lost after the message was transmitted: ${message}`,
      responseCode,
    );
  }
  if (code === 'EAUTH')
    return new SmtpSendError('PERMANENT', code, `Authentication failed: ${message}`, responseCode);
  if (code === 'EENVELOPE') return new SmtpSendError('PERMANENT', code, message, responseCode);
  if (dataStarted === false) return new SmtpSendError('TRANSIENT', code, message, responseCode);

  const cmd = (e.command ?? '').toUpperCase();
  const preData =
    ['CONN', 'EHLO', 'HELO', 'LHLO', 'STARTTLS', 'MAIL FROM', 'RCPT TO'].includes(cmd) ||
    cmd.startsWith('AUTH');
  return new SmtpSendError(preData ? 'TRANSIENT' : 'AMBIGUOUS', code, message, responseCode);
}

/** Rejects SMTP hosts outside SMTP_ALLOWED_HOSTS (when the list is set). */
export function assertSmtpHostAllowed(host: string, allowed = env.SMTP_ALLOWED_HOSTS): void {
  if (allowed.length > 0 && !allowed.includes(host.trim().toLowerCase())) {
    throw new SmtpSendError(
      'PERMANENT',
      'HOST_NOT_ALLOWED',
      `SMTP host ${host} is not allowed on this server (allowed: ${allowed.join(', ')})`,
    );
  }
}

function openConnection(creds: SmtpCredentials): SMTPConnection {
  assertSmtpHostAllowed(creds.host);
  const local = creds.host === '127.0.0.1' || creds.host === 'localhost';
  const conn = new SMTPConnection({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    // Ethereal and most providers support STARTTLS on 587; require it unless local.
    requireTLS: !creds.secure && !local,
    ignoreTLS: local,
    connectionTimeout: Math.min(env.SMTP_TIMEOUT_MS, 15_000),
    greetingTimeout: Math.min(env.SMTP_TIMEOUT_MS, 15_000),
    socketTimeout: env.SMTP_TIMEOUT_MS,
  });
  return conn;
}

/**
 * Socket-level failures (timeouts, resets) are reported through the
 * connection's 'error' / 'end' events rather than the pending operation's
 * callback, so every operation is raced against this promise.
 */
function connectionFailure(conn: SMTPConnection): Promise<never> {
  const p = new Promise<never>((_, reject) => {
    conn.on('error', reject);
    conn.once('end', () =>
      reject(Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNECTION' })),
    );
  });
  p.catch(() => undefined); // observed via Promise.race; avoid unhandled rejection
  return p;
}

function connectAndLogin(conn: SMTPConnection, creds: SmtpCredentials): Promise<void> {
  return new Promise((resolve, reject) => {
    conn.connect((err?: Error) => {
      if (err) return reject(err);
      conn.login({ user: creds.user, pass: creds.pass }, (loginErr?: Error | null) =>
        loginErr ? reject(loginErr) : resolve(),
      );
    });
  });
}

function closeConnection(conn: SMTPConnection): void {
  try {
    conn.quit();
  } catch {
    conn.close();
  }
}

/**
 * Sends one message. Resolves only when the server replied 2xx to the end of
 * DATA for the recipient; otherwise throws a classified SmtpSendError.
 */
export async function sendMail(creds: SmtpCredentials, msg: OutgoingMessage): Promise<SendResult> {
  const raw = await new MailComposer({
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    messageId: msg.messageId,
    headers: msg.headers,
  })
    .compile()
    .build();

  // SMTPConnection pipes the message only after MAIL FROM / RCPT TO / DATA
  // have succeeded, so the first read of this stream marks exactly the point
  // after which the server may have the message.
  let dataStarted = false;
  const body = new Readable({
    read() {
      dataStarted = true;
      this.push(raw);
      this.push(null);
    },
  });

  const conn = openConnection(creds);
  const failure = connectionFailure(conn);
  try {
    await Promise.race([connectAndLogin(conn, creds), failure]);
    const info = await Promise.race([
      new Promise<SMTPConnection.SentMessageInfo>((resolve, reject) =>
        conn.send({ from: msg.from.address, to: [msg.to] }, body, (err, result) =>
          err ? reject(err) : resolve(result),
        ),
      ),
      failure,
    ]);
    const accepted = info.accepted.map((a) => String(a).toLowerCase());
    if (!accepted.includes(msg.to.toLowerCase()) || !/^2\d\d/.test(info.response ?? '')) {
      throw new SmtpSendError(
        'PERMANENT',
        'NOT_ACCEPTED',
        `Recipient not accepted: ${info.response ?? 'no response'}`,
      );
    }
    const preview = nodemailer.getTestMessageUrl({ response: info.response } as never);
    return {
      messageId: msg.messageId ?? '',
      response: info.response,
      previewUrl: typeof preview === 'string' ? preview : null,
    };
  } catch (err) {
    if (err instanceof SmtpSendError) throw err;
    throw classifySmtpError(err, dataStarted);
  } finally {
    closeConnection(conn);
  }
}

export async function verifySmtp(creds: SmtpCredentials): Promise<void> {
  const conn = openConnection(creds);
  const failure = connectionFailure(conn);
  try {
    await Promise.race([connectAndLogin(conn, creds), failure]);
  } catch (err) {
    throw classifySmtpError(err, false);
  } finally {
    closeConnection(conn);
  }
}

/** Creates a brand-new Ethereal test inbox via Ethereal's public API. */
/**
 * Creates a brand-new Ethereal test account. Nodemailer caches the first
 * account it creates for the lifetime of the process (`ETHEREAL_CACHE`,
 * default on), so every later call would return the same mailbox. Each
 * "New Ethereal inbox" must be a fresh account, so the cache is switched off
 * for this call only. Nodemailer reads the setting synchronously when
 * `createTestAccount()` is invoked, so restoring it straight away is safe.
 */
export async function createEtherealAccount(): Promise<SmtpCredentials & { web: string }> {
  const previous = process.env.ETHEREAL_CACHE;
  process.env.ETHEREAL_CACHE = 'no';
  let pending: ReturnType<typeof nodemailer.createTestAccount>;
  try {
    pending = nodemailer.createTestAccount();
  } finally {
    if (previous === undefined) delete process.env.ETHEREAL_CACHE;
    else process.env.ETHEREAL_CACHE = previous;
  }
  const account = await pending;
  return {
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    user: account.user,
    pass: account.pass,
    web: account.web,
  };
}
