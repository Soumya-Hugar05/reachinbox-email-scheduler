/**
 * Shared harness for the load and restart-recovery scripts.
 *
 * Runs against the isolated test database (reachinbox_test) with its own
 * queue prefix and Elasticsearch index prefix, so development data is never
 * touched. Workers are started as separate OS processes running the real
 * worker entry point (src/worker.ts).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://reachinbox:reachinbox_dev_password@localhost:5433/reachinbox_test?schema=public';

/** Must be called before importing any src/ module. */
export function configureEnv(
  prefix: string,
  overrides: Record<string, string> = {},
): Record<string, string> {
  const vars: Record<string, string> = {
    NODE_ENV: 'production',
    LOG_LEVEL: 'warn',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/2',
    ELASTICSEARCH_URL: process.env.TEST_ELASTICSEARCH_URL ?? 'http://localhost:9200',
    ELASTICSEARCH_INDEX_PREFIX: `${prefix}_`,
    QUEUE_PREFIX: prefix,
    SESSION_SECRET: 'script-session-secret-0123456789-abcdefghijkl',
    ENCRYPTION_KEY: 'b2'.repeat(32),
    FRONTEND_URL: 'http://localhost:5173',
    API_PUBLIC_URL: 'http://localhost:4000',
    COOKIE_SECURE: 'false',
    API_RATE_LIMIT_PER_MINUTE: '100000',
    SMTP_TIMEOUT_MS: '10000',
    ...overrides,
  };
  Object.assign(process.env, vars);
  return vars;
}

export function migrateTestDatabase(): void {
  execSync('npx prisma migrate deploy', {
    cwd: BACKEND_DIR,
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
}

export interface WorkerProcess {
  name: string;
  child: ChildProcess;
  output: string[];
}

/** Starts src/worker.ts in a separate Node.js process. */
export function startWorkerProcess(name: string, env: Record<string, string>): WorkerProcess {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/worker.ts'], {
    cwd: BACKEND_DIR,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  child.stdout?.on('data', (d: Buffer) => output.push(d.toString()));
  child.stderr?.on('data', (d: Buffer) => output.push(d.toString()));
  return { name, child, output };
}

/** Hard-kills a worker process (simulates a crash / container kill). */
export async function killWorker(w: WorkerProcess): Promise<void> {
  if (w.child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    w.child.once('exit', () => resolve());
    w.child.kill('SIGKILL');
  });
}

export async function waitUntil(
  label: string,
  fn: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<number> {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Date.now() - start;
}

export function check(
  results: Array<{ name: string; pass: boolean; detail: string }>,
  name: string,
  pass: boolean,
  detail: string,
): void {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
