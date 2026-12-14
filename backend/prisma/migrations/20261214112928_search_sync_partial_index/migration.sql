-- Rows whose latest version has not yet been written to Elasticsearch.
-- Partial index keeps the search-sync scan cheap: it only contains dirty rows.
CREATE INDEX "scheduled_emails_search_dirty_idx"
  ON "scheduled_emails" ("updatedAt")
  WHERE "version" > "indexedVersion";

-- Pending outbox events, oldest first.
CREATE INDEX "transactional_outbox_pending_idx"
  ON "transactional_outbox" ("availableAt")
  WHERE "status" = 'PENDING';

-- Guard rails that the application also validates.
ALTER TABLE "scheduled_emails"
  ADD CONSTRAINT "scheduled_emails_attempt_count_check" CHECK ("attemptCount" >= 0);
ALTER TABLE "email_campaigns"
  ADD CONSTRAINT "email_campaigns_delay_check" CHECK ("delayMs" >= 0),
  ADD CONSTRAINT "email_campaigns_hourly_limit_check" CHECK ("hourlyLimit" > 0);
