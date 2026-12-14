import type { Request, Response } from 'express';
import { currentUser } from '../middleware/auth.js';
import {
  createSender,
  deleteSender,
  listSenders,
  updateSender,
  verifySender,
} from '../services/senderService.js';
import { createSenderBody, updateSenderBody, uuidParam } from '../validators/schemas.js';

export async function list(req: Request, res: Response): Promise<void> {
  res.json({ data: await listSenders(currentUser(req).id) });
}

export async function create(req: Request, res: Response): Promise<void> {
  const sender = await createSender(currentUser(req).id, createSenderBody.parse(req.body));
  res.status(201).json({ data: sender });
}

export async function update(req: Request, res: Response): Promise<void> {
  const { id } = uuidParam.parse(req.params);
  res.json({ data: await updateSender(currentUser(req).id, id, updateSenderBody.parse(req.body)) });
}

export async function verify(req: Request, res: Response): Promise<void> {
  const { id } = uuidParam.parse(req.params);
  res.json({ data: await verifySender(currentUser(req).id, id) });
}

export async function remove(req: Request, res: Response): Promise<void> {
  const { id } = uuidParam.parse(req.params);
  await deleteSender(currentUser(req).id, id);
  res.status(204).end();
}
