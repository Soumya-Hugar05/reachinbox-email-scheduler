import { describe, expect, it } from 'vitest';
import {
  createEtherealAccount,
  sendMail,
  verifySmtp,
} from '../../src/integrations/smtp/smtpClient.js';

/**
 * LIVE test — talks to the real Ethereal service over the internet.
 * Run with: npm run test:live
 * Uses SMTP_USER / SMTP_PASS from the environment if set, otherwise creates a
 * fresh Ethereal account.
 */
describe('Ethereal SMTP (live)', () => {
  it('verifies credentials, sends a real message and returns a preview URL', async () => {
    const creds =
      process.env.LIVE_SMTP_USER && process.env.LIVE_SMTP_PASS
        ? {
            host: 'smtp.ethereal.email',
            port: 587,
            secure: false,
            user: process.env.LIVE_SMTP_USER,
            pass: process.env.LIVE_SMTP_PASS,
          }
        : await createEtherealAccount();

    await verifySmtp(creds);
    const result = await sendMail(creds, {
      from: { name: 'ReachInbox Live Test', address: creds.user },
      to: 'recipient@example.com',
      subject: `ReachInbox live SMTP test ${new Date().toISOString()}`,
      text: 'This message was sent by the automated live Ethereal test.',
      messageId: `<live-${Date.now()}@reachinbox.scheduler>`,
    });

    expect(result.response).toMatch(/^250/);
    expect(result.previewUrl).toMatch(/^https:\/\/ethereal\.email\/message\//);
    console.log(`Ethereal preview: ${result.previewUrl}`);
  });

  it('rejects wrong credentials as a permanent authentication failure', async () => {
    const creds = await createEtherealAccount();
    await expect(verifySmtp({ ...creds, pass: 'definitely-wrong' })).rejects.toMatchObject({
      kind: 'PERMANENT',
      code: 'EAUTH',
    });
  });
});
