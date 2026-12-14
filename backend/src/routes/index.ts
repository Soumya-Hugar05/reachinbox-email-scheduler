import express, { Router } from 'express';
import * as auth from '../controllers/authController.js';
import * as emails from '../controllers/emailController.js';
import * as health from '../controllers/healthController.js';
import * as senders from '../controllers/senderController.js';
import * as slack from '../controllers/slackController.js';
import { requireAuth, requireCsrf } from '../middleware/auth.js';
import { authLimiter, scheduleLimiter } from '../middleware/rateLimit.js';

export function apiRouter(): Router {
  const r = Router();

  // ---- public ----
  r.get('/health', health.health);
  r.get('/ready', health.ready);
  r.get('/auth/config', auth.authConfig);
  r.get('/auth/google', authLimiter, auth.startGoogleLogin);
  r.get('/auth/google/callback', authLimiter, auth.googleCallback);
  // State is validated server-side (see slackService), so no session is required here.
  r.get('/integrations/slack/callback', authLimiter, slack.callback);

  // ---- authenticated ----
  const p = Router();
  p.use(requireAuth, requireCsrf);

  p.get('/auth/me', auth.me);
  p.post('/auth/logout', auth.logout);

  p.get('/senders', senders.list);
  p.post('/senders', senders.create);
  p.patch('/senders/:id', senders.update);
  p.post('/senders/:id/verify', senders.verify);
  p.delete('/senders/:id', senders.remove);

  // Large recipient lists: allow a bigger JSON body on this route only.
  p.post('/emails/schedule', scheduleLimiter, express.json({ limit: '5mb' }), emails.schedule);
  p.get('/emails/scheduled', emails.scheduled);
  p.get('/emails/sent', emails.sent);
  p.get('/emails/search', emails.searchHandler);
  p.get('/emails/stats', emails.stats);
  p.get('/emails/:id', emails.detail);

  p.get('/integrations/slack/connect', slack.connect);
  p.get('/integrations/slack/status', slack.status);
  p.post('/integrations/slack/disconnect', slack.disconnect);
  p.post('/integrations/slack/test', slack.test);

  r.use(p);
  return r;
}
