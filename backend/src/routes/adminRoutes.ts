import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { Router } from 'express';
import { requireAdmin } from '../middleware/auth.js';
import { emailQueue, searchQueue, slackQueue } from '../queues/index.js';

export const BULL_BOARD_PATH = '/admin/queues';

/**
 * Bull Board, mounted behind session authentication + ADMIN_EMAILS
 * authorisation. Read-only: operators can inspect waiting / delayed / active /
 * completed / failed jobs and attempts, but cannot mutate queues from the UI.
 * Job payloads only contain IDs, so no email bodies or credentials are shown.
 */
export function adminRouter(): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(BULL_BOARD_PATH);
  createBullBoard({
    queues: [
      new BullMQAdapter(emailQueue(), { readOnlyMode: true, description: 'Scheduled email sends' }),
      new BullMQAdapter(slackQueue(), {
        readOnlyMode: true,
        description: 'Slack rate-limit notifications',
      }),
      new BullMQAdapter(searchQueue(), { readOnlyMode: true, description: 'Elasticsearch sync' }),
    ],
    serverAdapter,
    options: {
      uiConfig: { boardTitle: 'ReachInbox Queues' },
    },
  });
  const r = Router();
  r.use(BULL_BOARD_PATH, requireAdmin, serverAdapter.getRouter());
  return r;
}
