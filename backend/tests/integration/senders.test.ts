import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { createUser, resetAll, sessionFor } from '../helpers/fixtures.js';
import { TestSmtpServer } from '../helpers/smtpServer.js';

/**
 * "New Ethereal inbox" against a local stand-in for the Ethereal account API
 * (api.nodemailer.com). The accounts it hands out point at a real local SMTP
 * server, so the sender's SMTP verification runs for real.
 */
describe('Ethereal senders', () => {
  const app = createApp();
  const smtp = new TestSmtpServer();
  let api: Server;
  let accountsIssued = 0;
  let repeatLastAccount = false;
  let previousApi: string | undefined;
  let auth: { cookie: string; csrf: string };

  beforeAll(async () => {
    await smtp.start();
    api = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/user') {
        res.writeHead(404).end();
        return;
      }
      if (!repeatLastAccount) accountsIssued++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          status: 'success',
          user: `inbox${accountsIssued}@ethereal.email`,
          pass: 'test-pass',
          smtp: { host: '127.0.0.1', port: smtp.port, secure: false },
          web: 'https://ethereal.email',
        }),
      );
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    previousApi = process.env.ETHEREAL_API;
    process.env.ETHEREAL_API = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  });

  beforeEach(async () => {
    await resetAll();
    accountsIssued = 0;
    repeatLastAccount = false;
    auth = await sessionFor((await createUser()).id);
  });

  afterAll(async () => {
    if (previousApi === undefined) delete process.env.ETHEREAL_API;
    else process.env.ETHEREAL_API = previousApi;
    await new Promise((r) => api.close(r));
    await smtp.stop();
    await resetAll();
  });

  const createEthereal = (name: string) =>
    request(app)
      .post('/api/senders')
      .set('Cookie', auth.cookie)
      .set('X-CSRF-Token', auth.csrf)
      .send({ type: 'ethereal', name });

  it('creates a fresh Ethereal account for every "New Ethereal inbox" in one process', async () => {
    // Regression: Nodemailer caches its first test account per process, so the
    // second request used to get the same mailbox and fail as a duplicate.
    const first = await createEthereal('First');
    const second = await createEthereal('Second');
    const third = await createEthereal('Third');
    expect([first.status, second.status, third.status]).toEqual([201, 201, 201]);
    const emails = [first, second, third].map((r) => r.body.data.email);
    expect(new Set(emails).size).toBe(3);
    expect(accountsIssued).toBe(3);
    expect(await prisma.sender.count()).toBe(3);
    for (const r of [first, second, third]) {
      expect(r.body.data.isEthereal).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain('test-pass');
    }
  });

  it('still rejects a sender whose address already exists', async () => {
    expect((await createEthereal('First')).status).toBe(201);
    repeatLastAccount = true; // the API hands out an address this user already has
    const duplicate = await createEthereal('Again');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.message).toMatch(/already exists/);
    expect(await prisma.sender.count()).toBe(1);
  });
});
