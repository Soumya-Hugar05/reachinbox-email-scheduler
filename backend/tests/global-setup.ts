import { execSync } from 'node:child_process';

/** Applies migrations to the isolated test database before integration tests. */
export default function setup(): void {
  const url =
    process.env.TEST_DATABASE_URL ??
    'postgresql://reachinbox:reachinbox_dev_password@localhost:5433/reachinbox_test?schema=public';
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: url },
  });
}
