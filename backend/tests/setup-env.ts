// Isolated configuration for automated tests: a separate PostgreSQL database,
// Redis logical DB 1, a "test_" Elasticsearch index and a "test" queue prefix.
// Override any of these with TEST_* variables.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://reachinbox:reachinbox_dev_password@localhost:5433/reachinbox_test?schema=public';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1';
process.env.ELASTICSEARCH_URL = process.env.TEST_ELASTICSEARCH_URL ?? 'http://localhost:9200';
process.env.ELASTICSEARCH_INDEX_PREFIX = 'test_';
process.env.QUEUE_PREFIX = 'test';
process.env.SESSION_SECRET = 'test-session-secret-0123456789-abcdefghijklmnop';
process.env.ENCRYPTION_KEY = 'a1'.repeat(32);
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.API_PUBLIC_URL = 'http://localhost:4000';
process.env.MIN_SEND_DELAY_MS ??= '0';
process.env.MAX_EMAILS_PER_HOUR_PER_SENDER ??= '200';
process.env.ADMIN_EMAILS = 'admin@example.com';
process.env.API_RATE_LIMIT_PER_MINUTE = '100000';
process.env.SMTP_TIMEOUT_MS = '2000';
process.env.PROCESSING_STALE_MS = '5000';
