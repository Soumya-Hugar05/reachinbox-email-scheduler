import type { Request, Response } from 'express';
import { currentUser } from '../middleware/auth.js';
import {
  emailStats,
  getEmail,
  listScheduled,
  listSent,
  search,
} from '../services/emailQueryService.js';
import { scheduleCampaign } from '../services/scheduleService.js';
import { badRequest } from '../utils/errors.js';
import { listEmailsQuery, scheduleBody, searchQuery, uuidParam } from '../validators/schemas.js';

const KEY_RE = /^[A-Za-z0-9._:-]{8,200}$/;

export async function schedule(req: Request, res: Response): Promise<void> {
  const user = currentUser(req);
  const input = scheduleBody.parse(req.body);
  const key = req.get('idempotency-key') ?? input.idempotencyKey;
  if (!key) throw badRequest('An Idempotency-Key header is required');
  if (!KEY_RE.test(key))
    throw badRequest('Idempotency-Key must be 8-200 characters of [A-Za-z0-9._:-]');
  const result = await scheduleCampaign(user.id, input, key);
  res.status(result.replayed ? 200 : 201).json({ data: result });
}

export async function scheduled(req: Request, res: Response): Promise<void> {
  res.json(await listScheduled(currentUser(req).id, listEmailsQuery.parse(req.query)));
}

export async function sent(req: Request, res: Response): Promise<void> {
  res.json(await listSent(currentUser(req).id, listEmailsQuery.parse(req.query)));
}

export async function searchHandler(req: Request, res: Response): Promise<void> {
  res.json(await search(currentUser(req).id, searchQuery.parse(req.query)));
}

export async function stats(req: Request, res: Response): Promise<void> {
  res.json({ data: await emailStats(currentUser(req).id) });
}

export async function detail(req: Request, res: Response): Promise<void> {
  const { id } = uuidParam.parse(req.params);
  res.json({ data: await getEmail(currentUser(req).id, id) });
}
