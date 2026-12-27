-- Up Migration
-- Stage 18: Additive performance indexes justified by EXPLAIN (ANALYZE, BUFFERS)
-- and repository query-path audit. Historical migrations 0001-0017 remain unchanged.
-- Zero table alterations, zero RLS/privilege changes, zero destructive operations.

-- 1. Pending auto-enrichment reconciler queue scan (0012 app.list_pending_auto_enrichments).
CREATE INDEX IF NOT EXISTS ix_res_ext_pending_auto_enrich
  ON app.resource_extractions (updated_at ASC, resource_id ASC)
  WHERE auto_enrichment_pending = true AND extraction_status IN ('extracted', 'limited');

-- 2. Active job capacity admission count per job_type and user (0010/0011 advisory-locked checks).
CREATE INDEX IF NOT EXISTS ix_bg_jobs_active_type_user
  ON app.background_jobs (job_type, user_id)
  WHERE status IN ('queued', 'running');

-- 3. Verification token cleanup by value (accounts-repo password reset/change & account deletion).
CREATE INDEX IF NOT EXISTS ix_verifications_value
  ON app.verifications (value);

-- 4. Expired/aged session cleanup scan (`OR created_at <= $1`).
CREATE INDEX IF NOT EXISTS ix_sessions_created_at
  ON app.sessions (created_at ASC);

-- 5. Cascade FK lookup indexes on notifications and notification deliveries.
CREATE INDEX IF NOT EXISTS ix_notifications_user_resource
  ON app.notifications (user_id, resource_id);

CREATE INDEX IF NOT EXISTS ix_notifications_reminder
  ON app.notifications (reminder_id);

CREATE INDEX IF NOT EXISTS ix_notif_deliveries_user_resource
  ON app.notification_deliveries (user_id, resource_id);

-- 6. Dashboard inbox preview (`status = 'active' AND progress_status = 'unreviewed'`).
CREATE INDEX IF NOT EXISTS ix_resources_user_active_progress_created
  ON app.resources (user_id, created_at DESC, id DESC)
  WHERE status = 'active' AND progress_status = 'unreviewed';

-- 7. Revoked email unsubscribe token cleanup (`OR (revoked_at IS NOT NULL AND revoked_at < ...)`).
CREATE INDEX IF NOT EXISTS ix_email_unsub_tokens_revoked_at
  ON app.email_unsubscribe_tokens (revoked_at ASC)
  WHERE revoked_at IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS app.ix_email_unsub_tokens_revoked_at;
DROP INDEX IF EXISTS app.ix_resources_user_active_progress_created;
DROP INDEX IF EXISTS app.ix_notif_deliveries_user_resource;
DROP INDEX IF EXISTS app.ix_notifications_reminder;
DROP INDEX IF EXISTS app.ix_notifications_user_resource;
DROP INDEX IF EXISTS app.ix_sessions_created_at;
DROP INDEX IF EXISTS app.ix_verifications_value;
DROP INDEX IF EXISTS app.ix_bg_jobs_active_type_user;
DROP INDEX IF EXISTS app.ix_res_ext_pending_auto_enrich;
