-- Up Migration
-- Stage 11: One-time revisit reminders and resource lifecycle progress.
-- Strictly additive & reversible; migrations 0001 through 0012 remain byte-for-byte unchanged.
--
-- Design invariants:
-- 1. Preserves existing app.resources.status ('active' | 'archived') for Stage 04-07 compatibility
--    by introducing separate progress_status ('unreviewed' | 'reviewed' | 'completed') columns.
-- 2. Stores authoritative due instants as UTC timestamptz(3) alongside IANA scheduling timezone
--    provenance.
-- 3. Enforces at most one active ('scheduled') reminder per resource via partial unique index.
-- 4. Composite FK (user_id, resource_id) -> app.resources (user_id, id) ON DELETE CASCADE
--    makes cross-owner attachment impossible even via direct SQL and removes reminders cleanly
--    when a resource or owning user is deleted.
-- 5. ENABLE + FORCE ROW LEVEL SECURITY protects app.reminders using transaction-local
--    app.current_user_id.
-- 6. Grants least-privilege DML strictly to app runtime roles; worker roles receive ZERO access
--    in Stage 11 (Stage 12 will introduce its narrow bounded dispatch interface).

-- 1. Extend app.resources with review/completion progress columns.
ALTER TABLE app.resources
  ADD COLUMN IF NOT EXISTS progress_status text NOT NULL DEFAULT 'unreviewed',
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz(3),
  ADD COLUMN IF NOT EXISTS completed_at timestamptz(3);

ALTER TABLE app.resources
  DROP CONSTRAINT IF EXISTS chk_resources_progress_status;
ALTER TABLE app.resources
  ADD CONSTRAINT chk_resources_progress_status
  CHECK (progress_status IN ('unreviewed', 'reviewed', 'completed'));

ALTER TABLE app.resources
  DROP CONSTRAINT IF EXISTS chk_resources_progress_timestamps;
ALTER TABLE app.resources
  ADD CONSTRAINT chk_resources_progress_timestamps
  CHECK (
    (progress_status = 'unreviewed' AND reviewed_at IS NULL AND completed_at IS NULL)
    OR (progress_status = 'reviewed' AND reviewed_at IS NOT NULL AND completed_at IS NULL)
    OR (progress_status = 'completed' AND completed_at IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS ix_resources_user_progress
  ON app.resources (user_id, progress_status, created_at DESC, id DESC);

-- 2. Dedicated owner-scoped one-time revisit reminders table.
CREATE TABLE IF NOT EXISTS app.reminders (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  resource_id uuid NOT NULL,
  due_at timestamptz(3) NOT NULL,
  scheduled_timezone text NOT NULL CHECK (char_length(scheduled_timezone) BETWEEN 1 AND 64),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_deadline')),
  source_enrichment_id uuid,
  source_extraction_generation integer CHECK (
    source_extraction_generation IS NULL OR source_extraction_generation >= 1
  ),
  source_deadline_index integer CHECK (
    source_deadline_index IS NULL OR (source_deadline_index >= 0 AND source_deadline_index < 3)
  ),
  source_deadline_decision text CHECK (
    source_deadline_decision IS NULL OR source_deadline_decision IN ('accepted', 'corrected')
  ),
  source_deadline_date_iso text CHECK (
    source_deadline_date_iso IS NULL OR source_deadline_date_iso ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ),
  source_deadline_label text CHECK (
    source_deadline_label IS NULL OR char_length(source_deadline_label) <= 120
  ),
  completed_at timestamptz(3),
  cancelled_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT fk_reminders_resource_owner
    FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources (user_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_reminders_user
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE,
  CONSTRAINT chk_reminders_terminal_timestamps CHECK (
    (status = 'scheduled' AND completed_at IS NULL AND cancelled_at IS NULL)
    OR (status = 'completed' AND completed_at IS NOT NULL AND cancelled_at IS NULL)
    OR (status = 'cancelled' AND cancelled_at IS NOT NULL AND completed_at IS NULL)
  ),
  CONSTRAINT chk_reminders_ai_provenance CHECK (
    (
      source = 'manual'
      AND source_enrichment_id IS NULL
      AND source_extraction_generation IS NULL
      AND source_deadline_index IS NULL
      AND source_deadline_decision IS NULL
      AND source_deadline_date_iso IS NULL
      AND source_deadline_label IS NULL
    )
    OR (
      source = 'ai_deadline'
      AND source_enrichment_id IS NOT NULL
      AND source_extraction_generation IS NOT NULL
      AND source_deadline_index IS NOT NULL
      AND source_deadline_decision IS NOT NULL
    )
  )
);

-- At most one active (scheduled) revisit reminder per resource.
CREATE UNIQUE INDEX IF NOT EXISTS uq_reminders_resource_active
  ON app.reminders (resource_id)
  WHERE status = 'scheduled';

-- Owner-scoped upcoming and overdue reminder listing & deterministic due-time pagination.
CREATE INDEX IF NOT EXISTS ix_reminders_user_scheduled_due
  ON app.reminders (user_id, due_at ASC, id ASC)
  WHERE status = 'scheduled';

-- Resource-to-reminder lookup (current and recent terminal reminders).
CREATE INDEX IF NOT EXISTS ix_reminders_resource_history
  ON app.reminders (user_id, resource_id, created_at DESC, id DESC);

-- Future bounded Stage 12 due-reminder discovery index (read-only contract; no worker grant yet).
CREATE INDEX IF NOT EXISTS ix_reminders_due_dispatch_stage12
  ON app.reminders (due_at ASC, id ASC)
  WHERE status = 'scheduled';

-- Mandatory Row-Level Security (default-deny when transaction-local context is unset).
ALTER TABLE app.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reminders FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_reminders_select ON app.reminders;
DROP POLICY IF EXISTS pol_reminders_insert ON app.reminders;
DROP POLICY IF EXISTS pol_reminders_update ON app.reminders;
DROP POLICY IF EXISTS pol_reminders_delete ON app.reminders;

CREATE POLICY pol_reminders_select ON app.reminders
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_reminders_insert ON app.reminders
  FOR INSERT
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_reminders_update ON app.reminders
  FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_reminders_delete ON app.reminders
  FOR DELETE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

-- Explicit least-privilege DML grants ONLY to API runtime roles (zero PUBLIC or worker access).
REVOKE ALL ON TABLE app.reminders FROM PUBLIC;

DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.reminders FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app.reminders TO %I', app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.reminders FROM %I', worker_role);
  END IF;
END
$$;

-- Advance readiness marker to Stage 11 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-11', applied_at = now()
WHERE id = 1;

-- Down Migration
-- Reverts Stage 11 reminders table and resource progress columns while preserving Stage 01-10 data.
UPDATE app.foundation_metadata
SET stage_version = 'stage-10', applied_at = now()
WHERE id = 1;

DROP TABLE IF EXISTS app.reminders;

DROP INDEX IF EXISTS app.ix_resources_user_progress;

ALTER TABLE app.resources
  DROP CONSTRAINT IF EXISTS chk_resources_progress_timestamps,
  DROP CONSTRAINT IF EXISTS chk_resources_progress_status,
  DROP COLUMN IF EXISTS completed_at,
  DROP COLUMN IF EXISTS reviewed_at,
  DROP COLUMN IF EXISTS progress_status;
