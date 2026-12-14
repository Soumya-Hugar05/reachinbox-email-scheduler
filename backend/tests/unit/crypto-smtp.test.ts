import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, signPayload, verifyPayload } from '../../src/utils/crypto.js';
import { assertSmtpHostAllowed, classifySmtpError } from '../../src/integrations/smtp/smtpClient.js';

describe('credential encryption', () => {
  it('round-trips and never produces the same ciphertext twice', () => {
    const a = encrypt('smtp-password');
    const b = encrypt('smtp-password');
    expect(a).not.toBe(b);
    expect(a).not.toContain('smtp-password');
    expect(decrypt(a)).toBe('smtp-password');
  });

  it('detects tampering (GCM authentication)', () => {
    const parts = encrypt('secret').split('.');
    const data = Buffer.from(parts[3]!, 'base64url');
    data[0] = data[0]! ^ 0xff;
    parts[3] = data.toString('base64url');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
});

describe('signed state payloads', () => {
  it('verifies untampered, unexpired payloads', () => {
    const token = signPayload({ s: 'state' }, 60_000);
    expect(verifyPayload<{ s: string }>(token)?.s).toBe('state');
  });

  it('rejects tampered or expired payloads', () => {
    const token = signPayload({ s: 'state' }, 60_000);
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ s: 'evil', exp: Date.now() + 60_000 })).toString(
      'base64url',
    );
    expect(verifyPayload(`${forged}.${sig}`)).toBeNull();
    expect(verifyPayload(`${body}.x${sig}`)).toBeNull();
    expect(verifyPayload(signPayload({ s: 'x' }, -1))).toBeNull();
    expect(verifyPayload(undefined)).toBeNull();
  });
});

describe('SMTP error classification', () => {
  const err = (props: Record<string, unknown>) => Object.assign(new Error('boom'), props);

  it('5xx replies are permanent', () => {
    expect(classifySmtpError(err({ code: 'EMESSAGE', responseCode: 550 })).kind).toBe('PERMANENT');
  });
  it('authentication failures are permanent', () => {
    expect(classifySmtpError(err({ code: 'EAUTH', responseCode: 535 })).kind).toBe('PERMANENT');
  });
  it('4xx replies are transient', () => {
    expect(classifySmtpError(err({ code: 'EMESSAGE', responseCode: 451 })).kind).toBe('TRANSIENT');
  });
  it('network errors before DATA are transient (nothing was submitted)', () => {
    expect(classifySmtpError(err({ code: 'ECONNECTION', command: 'CONN' })).kind).toBe('TRANSIENT');
    expect(classifySmtpError(err({ code: 'ETIMEDOUT', command: 'RCPT TO' })).kind).toBe(
      'TRANSIENT',
    );
  });
  it('network errors during/after DATA are ambiguous (may have been delivered)', () => {
    expect(classifySmtpError(err({ code: 'ETIMEDOUT', command: 'DATA' })).kind).toBe('AMBIGUOUS');
    expect(classifySmtpError(err({ code: 'ECONNRESET', command: 'MESSAGE' })).kind).toBe(
      'AMBIGUOUS',
    );
  });
  it('uses the measured data phase when known (timeouts report command CONN)', () => {
    expect(classifySmtpError(err({ code: 'ETIMEDOUT', command: 'CONN' }), true).kind).toBe(
      'AMBIGUOUS',
    );
    expect(classifySmtpError(err({ code: 'ETIMEDOUT', command: 'CONN' }), false).kind).toBe(
      'TRANSIENT',
    );
    // An explicit server reply is authoritative even after data was sent.
    expect(classifySmtpError(err({ responseCode: 451 }), true).kind).toBe('TRANSIENT');
    expect(classifySmtpError(err({ responseCode: 552 }), true).kind).toBe('PERMANENT');
  });
  it('unknown errors are treated conservatively as ambiguous', () => {
    expect(classifySmtpError(err({})).kind).toBe('AMBIGUOUS');
  });
});

describe('SMTP host allowlist', () => {
  it('allows any host when the list is empty', () => {
    expect(() => assertSmtpHostAllowed('smtp.example.com', [])).not.toThrow();
  });

  it('allows listed hosts (case-insensitive) and rejects the rest', () => {
    const allowed = ['smtp.ethereal.email'];
    expect(() => assertSmtpHostAllowed('SMTP.Ethereal.Email', allowed)).not.toThrow();
    expect(() => assertSmtpHostAllowed('192.168.1.10', allowed)).toThrow(/not allowed/);
    expect(() => assertSmtpHostAllowed('host.docker.internal', allowed)).toThrow(/not allowed/);
  });
});
