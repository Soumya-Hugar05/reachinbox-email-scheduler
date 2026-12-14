import { Client, errors } from '@elastic/elasticsearch';
import type { EmailStatus } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export const EMAIL_INDEX = `${env.ELASTICSEARCH_INDEX_PREFIX}emails-v1`;

let client: Client | undefined;
export function esClient(): Client {
  client ??= new Client({
    node: env.ELASTICSEARCH_URL,
    requestTimeout: 10_000,
    maxRetries: 2,
  });
  return client;
}

export async function closeEs(): Promise<void> {
  if (client) {
    await client.close();
    client = undefined;
  }
}

/** Document shape. PostgreSQL remains the source of truth; this is a read model. */
export interface EmailDocument {
  emailId: string;
  userId: string;
  campaignId: string;
  senderId: string;
  senderEmail: string;
  recipient: string;
  subject: string;
  body: string;
  status: EmailStatus;
  scheduledAt: string;
  nextEligibleAt: string;
  sentAt: string | null;
  failureReason: string | null;
  attemptCount: number;
  previewUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

const MAPPINGS = {
  dynamic: 'strict' as const,
  properties: {
    emailId: { type: 'keyword' as const },
    userId: { type: 'keyword' as const },
    campaignId: { type: 'keyword' as const },
    senderId: { type: 'keyword' as const },
    senderEmail: {
      type: 'text' as const,
      analyzer: 'email_analyzer',
      fields: { keyword: { type: 'keyword' as const } },
    },
    recipient: {
      type: 'text' as const,
      analyzer: 'email_analyzer',
      fields: { keyword: { type: 'keyword' as const } },
    },
    subject: {
      type: 'text' as const,
      fields: { keyword: { type: 'keyword' as const, ignore_above: 512 } },
    },
    body: { type: 'text' as const },
    status: { type: 'keyword' as const },
    scheduledAt: { type: 'date' as const },
    nextEligibleAt: { type: 'date' as const },
    sentAt: { type: 'date' as const },
    failureReason: { type: 'text' as const },
    attemptCount: { type: 'integer' as const },
    previewUrl: { type: 'keyword' as const, index: false },
    createdAt: { type: 'date' as const },
    updatedAt: { type: 'date' as const },
  },
};

const SETTINGS = {
  number_of_shards: 1,
  number_of_replicas: 0,
  analysis: {
    tokenizer: {
      // Splits addresses into searchable parts: "jane.doe@acme.io" -> jane, doe, acme, io
      email_parts: { type: 'pattern' as const, pattern: '[^\\p{L}\\p{N}]+' },
    },
    analyzer: {
      email_analyzer: {
        type: 'custom' as const,
        tokenizer: 'email_parts',
        filter: ['lowercase'],
      },
    },
  },
};

export async function ensureEmailIndex(): Promise<void> {
  const es = esClient();
  const exists = await es.indices.exists({ index: EMAIL_INDEX });
  if (exists) return;
  try {
    await es.indices.create({ index: EMAIL_INDEX, settings: SETTINGS, mappings: MAPPINGS });
    logger.info({ index: EMAIL_INDEX }, 'created elasticsearch index');
  } catch (err) {
    // Another process may have created it concurrently.
    if (
      err instanceof errors.ResponseError &&
      err.body?.error?.type === 'resource_already_exists_exception'
    ) {
      return;
    }
    throw err;
  }
}

export interface VersionedDocument {
  doc: EmailDocument;
  version: number;
}

/**
 * Bulk-indexes documents with external versioning, so a stale write can never
 * overwrite a newer one. Returns ids that were written or were already newer.
 */
export async function bulkIndexEmails(items: VersionedDocument[]): Promise<{
  synced: Array<{ id: string; version: number }>;
  failed: Array<{ id: string; reason: string }>;
}> {
  if (items.length === 0) return { synced: [], failed: [] };
  const operations = items.flatMap(({ doc, version }) => [
    {
      index: { _index: EMAIL_INDEX, _id: doc.emailId, version, version_type: 'external' as const },
    },
    doc,
  ]);
  const res = await esClient().bulk({ operations, refresh: false });
  const synced: Array<{ id: string; version: number }> = [];
  const failed: Array<{ id: string; reason: string }> = [];
  res.items.forEach((item, i) => {
    const op = item.index;
    const src = items[i];
    if (!op || !src) return;
    // 409 = a newer (or equal) version is already indexed: nothing to do.
    if (!op.error || op.status === 409) synced.push({ id: src.doc.emailId, version: src.version });
    else failed.push({ id: src.doc.emailId, reason: op.error.reason ?? op.error.type });
  });
  return { synced, failed };
}

export interface SearchParams {
  userId: string;
  q?: string;
  statuses?: EmailStatus[];
  dateField?: 'scheduledAt' | 'sentAt' | 'createdAt';
  from?: Date;
  to?: Date;
  page: number;
  pageSize: number;
}

export interface SearchHit {
  id: string;
  score: number | null;
  doc: EmailDocument;
  highlight?: Record<string, string[]>;
}

export async function searchEmails(
  params: SearchParams,
): Promise<{ total: number; hits: SearchHit[] }> {
  const filter: object[] = [{ term: { userId: params.userId } }];
  if (params.statuses?.length) filter.push({ terms: { status: params.statuses } });
  if (params.from || params.to) {
    filter.push({
      range: {
        [params.dateField ?? 'scheduledAt']: {
          ...(params.from ? { gte: params.from.toISOString() } : {}),
          ...(params.to ? { lte: params.to.toISOString() } : {}),
        },
      },
    });
  }

  const q = params.q?.trim();
  const must: object[] = q
    ? [
        {
          bool: {
            should: [
              {
                multi_match: {
                  query: q,
                  fields: ['recipient^4', 'subject^3', 'body', 'senderEmail'],
                  type: 'best_fields',
                  operator: 'and',
                  fuzziness: 'AUTO',
                  prefix_length: 2,
                },
              },
              { prefix: { 'recipient.keyword': { value: q.toLowerCase(), boost: 5 } } },
              { match_phrase_prefix: { subject: { query: q, boost: 2 } } },
            ],
            minimum_should_match: 1,
          },
        },
      ]
    : [];

  const from = (params.page - 1) * params.pageSize;
  if (from + params.pageSize > 10_000) {
    throw new Error('Search pagination is limited to the first 10,000 results');
  }

  const res = await esClient().search<EmailDocument>({
    index: EMAIL_INDEX,
    from,
    size: params.pageSize,
    track_total_hits: true,
    query: { bool: { filter, must } },
    sort: q ? ['_score', { scheduledAt: 'desc' }] : [{ scheduledAt: 'desc' }],
    highlight: q
      ? {
          pre_tags: ['<mark>'],
          post_tags: ['</mark>'],
          fields: { subject: {}, body: { fragment_size: 120, number_of_fragments: 1 } },
        }
      : undefined,
  });

  const total = typeof res.hits.total === 'number' ? res.hits.total : (res.hits.total?.value ?? 0);
  return {
    total,
    hits: res.hits.hits
      .filter((h) => h._source)
      .map((h) => ({
        id: h._id ?? (h._source as EmailDocument).emailId,
        score: h._score ?? null,
        doc: h._source as EmailDocument,
        highlight: h.highlight,
      })),
  };
}

export async function pingEs(): Promise<boolean> {
  try {
    return await esClient().ping();
  } catch {
    return false;
  }
}
