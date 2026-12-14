import type { Sender } from '@prisma/client';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../config/prisma.js';
import type { SmtpSendError } from '../integrations/smtp/smtpClient.js';
import {
  createEtherealAccount,
  verifySmtp,
  type SmtpCredentials,
} from '../integrations/smtp/smtpClient.js';
import type { CreateSenderInput, UpdateSenderInput } from '../validators/schemas.js';
import { decrypt, encrypt } from '../utils/crypto.js';
import { AppError, badRequest, conflict, notFound } from '../utils/errors.js';
import { effectiveHourlyLimit } from '../utils/scheduling.js';
import { PENDING_STATUSES } from '../utils/statusMachine.js';

/** API representation: credentials are never included. */
export function toPublicSender(s: Sender) {
  return {
    id: s.id,
    name: s.name,
    email: s.email,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    smtpSecure: s.smtpSecure,
    smtpUser: s.smtpUser,
    hourlyLimit: s.hourlyLimit,
    effectiveHourlyLimit: effectiveHourlyLimit(env.MAX_EMAILS_PER_HOUR_PER_SENDER, s.hourlyLimit),
    isEthereal: s.isEthereal,
    etherealInboxUrl: s.isEthereal ? 'https://ethereal.email/messages' : null,
    verifiedAt: s.verifiedAt,
    createdAt: s.createdAt,
  };
}
export type PublicSender = ReturnType<typeof toPublicSender>;

export async function listSenders(userId: string): Promise<PublicSender[]> {
  const senders = await prisma.sender.findMany({
    where: { userId, archivedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  return senders.map(toPublicSender);
}

async function verifyOrThrow(creds: SmtpCredentials): Promise<void> {
  try {
    await verifySmtp(creds);
  } catch (err) {
    const e = err as SmtpSendError;
    throw new AppError(
      422,
      'SMTP_VERIFICATION_FAILED',
      `Could not connect to the SMTP server: ${e.message}`,
    );
  }
}

export async function createSender(
  userId: string,
  input: CreateSenderInput,
): Promise<PublicSender> {
  let creds: SmtpCredentials;
  let email: string;
  let isEthereal: boolean;

  if (input.type === 'ethereal') {
    let account;
    try {
      account = await createEtherealAccount();
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'ethereal account creation failed');
      throw new AppError(
        502,
        'ETHEREAL_UNAVAILABLE',
        'Could not create an Ethereal account. Please try again.',
      );
    }
    creds = account;
    email = account.user;
    isEthereal = true;
  } else if (input.type === 'default') {
    if (!env.SMTP_USER || !env.SMTP_PASS) {
      throw badRequest(
        'No default SMTP account is configured on the server (SMTP_USER / SMTP_PASS).',
      );
    }
    creds = {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    };
    email = env.SMTP_USER;
    isEthereal = env.SMTP_HOST.includes('ethereal.email');
  } else {
    creds = {
      host: input.smtpHost,
      port: input.smtpPort,
      secure: input.smtpSecure,
      user: input.smtpUser,
      pass: input.smtpPass,
    };
    email = input.email;
    isEthereal = input.smtpHost.includes('ethereal.email');
  }

  await verifyOrThrow(creds);
  email = email.toLowerCase();

  const existing = await prisma.sender.findUnique({ where: { userId_email: { userId, email } } });
  if (existing && !existing.archivedAt)
    throw conflict(`A sender with address ${email} already exists`);

  const data = {
    name: input.name,
    smtpHost: creds.host,
    smtpPort: creds.port,
    smtpSecure: creds.secure,
    smtpUser: creds.user,
    smtpPassEnc: encrypt(creds.pass),
    hourlyLimit: input.hourlyLimit ?? null,
    isEthereal,
    verifiedAt: new Date(),
    archivedAt: null,
  };
  const sender = existing
    ? await prisma.sender.update({ where: { id: existing.id }, data })
    : await prisma.sender.create({ data: { ...data, userId, email } });
  return toPublicSender(sender);
}

async function ownedSender(userId: string, id: string): Promise<Sender> {
  // Ownership is part of the lookup: another user's sender is simply "not found".
  const sender = await prisma.sender.findFirst({ where: { id, userId, archivedAt: null } });
  if (!sender) throw notFound('Sender not found');
  return sender;
}

export async function updateSender(
  userId: string,
  id: string,
  input: UpdateSenderInput,
): Promise<PublicSender> {
  const sender = await ownedSender(userId, id);
  if (input.smtpPass) {
    await verifyOrThrow({
      host: sender.smtpHost,
      port: sender.smtpPort,
      secure: sender.smtpSecure,
      user: sender.smtpUser,
      pass: input.smtpPass,
    });
  }
  const updated = await prisma.sender.update({
    where: { id: sender.id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.hourlyLimit !== undefined ? { hourlyLimit: input.hourlyLimit } : {}),
      ...(input.smtpPass ? { smtpPassEnc: encrypt(input.smtpPass), verifiedAt: new Date() } : {}),
    },
  });
  return toPublicSender(updated);
}

export async function verifySender(userId: string, id: string): Promise<PublicSender> {
  const sender = await ownedSender(userId, id);
  await verifyOrThrow({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    user: sender.smtpUser,
    pass: decrypt(sender.smtpPassEnc),
  });
  const updated = await prisma.sender.update({
    where: { id: sender.id },
    data: { verifiedAt: new Date() },
  });
  return toPublicSender(updated);
}

/** Archives a sender. Refused while it still has unsent emails. */
export async function deleteSender(userId: string, id: string): Promise<void> {
  const sender = await ownedSender(userId, id);
  const pending = await prisma.scheduledEmail.count({
    where: { senderId: sender.id, status: { in: [...PENDING_STATUSES] } },
  });
  if (pending > 0) {
    throw conflict(
      `This sender still has ${pending} scheduled email(s). Wait for them to finish before removing it.`,
    );
  }
  await prisma.sender.update({ where: { id: sender.id }, data: { archivedAt: new Date() } });
}
