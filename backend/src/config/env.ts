import { existsSync } from 'node:fs';
import { z } from 'zod';

// Load backend/.env for local development. Variables already present in the
// process environment (Docker, CI, tests) always take precedence.
if (process.env.NODE_ENV !== 'test' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    FRONTEND_URL: z.url().default('http://localhost:5173'),
    // Public base URL of the API, used to build OAuth redirect defaults.
    API_PUBLIC_URL: z.url().default('http://localhost:4000'),
    TRUST_PROXY: bool.default(false),

    // --- Required infrastructure ---
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    ELASTICSEARCH_URL: z.url().default('http://localhost:9200'),
    ELASTICSEARCH_INDEX_PREFIX: z
      .string()
      .regex(/^[a-z0-9_-]*$/, 'lower-case letters, digits, _ and - only')
      .default(''),
    QUEUE_PREFIX: z.string().min(1).default('reachinbox'),

    // --- Required secrets ---
    SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
    ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),
    COOKIE_SECURE: bool.optional(),
    SESSION_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .default(24 * 7),

    // --- Scheduling / throughput ---
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
    MIN_SEND_DELAY_MS: z.coerce.number().int().min(0).max(3_600_000).default(2000),
    MAX_EMAILS_PER_HOUR_PER_SENDER: z.coerce.number().int().min(1).max(100_000).default(200),
    // Length of the rate-limit window. Production default is one UTC hour;
    // tests shorten it. Windows are aligned to the Unix epoch, so 3600000 = UTC clock hours.
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(3_600_000),
    MAX_RECIPIENTS_PER_CAMPAIGN: z.coerce.number().int().min(1).max(100_000).default(10_000),
    MAX_PENDING_EMAILS_PER_USER: z.coerce.number().int().min(1).default(100_000),
    MAX_SEND_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    RETRY_BASE_DELAY_MS: z.coerce.number().int().min(100).default(30_000),
    // A PROCESSING row whose lock is older than this is considered abandoned.
    PROCESSING_STALE_MS: z.coerce.number().int().min(5000).default(120_000),
    SMTP_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),

    // --- Default SMTP account (optional; used by scripts and the "import default sender" action) ---
    SMTP_HOST: z.string().default('smtp.ethereal.email'),
    SMTP_PORT: z.coerce.number().int().default(587),
    SMTP_SECURE: bool.default(false),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    // Comma-separated SMTP hosts senders may use (e.g. smtp.ethereal.email on a
    // public demo). Empty = any host.
    SMTP_ALLOWED_HOSTS: csv,

    // --- Google OAuth (required to sign in) ---
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    GOOGLE_CALLBACK_URL: optionalString,

    // --- Slack OAuth (required for Slack notifications) ---
    SLACK_CLIENT_ID: optionalString,
    SLACK_CLIENT_SECRET: optionalString,
    SLACK_REDIRECT_URI: optionalString,

    ADMIN_EMAILS: csv,
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    GOOGLE_CALLBACK_URL:
      env.GOOGLE_CALLBACK_URL ?? `${env.API_PUBLIC_URL}/api/auth/google/callback`,
    SLACK_REDIRECT_URI:
      env.SLACK_REDIRECT_URI ?? `${env.API_PUBLIC_URL}/api/integrations/slack/callback`,
  }));

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

export const env: Env = parseEnv(process.env);

export const isGoogleConfigured = (e: Env = env): boolean =>
  Boolean(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET);

export const isSlackConfigured = (e: Env = env): boolean =>
  Boolean(e.SLACK_CLIENT_ID && e.SLACK_CLIENT_SECRET);
