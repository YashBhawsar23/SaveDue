-- Up Migration
-- Stage 08: Durable PostgreSQL-backed background job infrastructure (`app.background_jobs`).
-- Strictly additive; migrations 0001 through 0006 remain byte-for-byte unchanged.
--
-- Security & isolation design:
-- - Owned by the migration role (`saved_resources_migrator` / `saved_resources_test_migrator`).
-- - Row-Level Security is ENABLED and FORCED on `app.background_jobs`.
-- - Zero SECURITY DEFINER functions are introduced.
-- - Composite FK `(user_id, resource_id) -> app.resources(user_id, id) ON DELETE CASCADE`
--   prevents cross-account resource references and guarantees atomic cleanup on resource,
--   bulk-resource, or account deletion.
-- - App runtime roles may SELECT/INSERT/DELETE their own jobs and cancel their own `queued`
--   jobs only; column grants + RLS forbid forging leases or mutating worker execution fields.
-- - Dedicated worker roles (`saved_resources_worker` / `saved_resources_test_worker`) may
--   SELECT/UPDATE execution columns and DELETE terminal rows only — zero access to user,
--   auth, session, resource, note, category, tag, preference, or migration-metadata tables.

CREATE TABLE IF NOT EXISTS app.background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL CHECK (job_type ~ '^[a-z][a-z0-9_.:-]{1,63}$'),
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  resource_id uuid,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'succeeded', 'dead_letter', 'cancelled')
  ),
  run_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  lease_token uuid,
  lease_owner text CHECK (
    lease_owner IS NULL OR char_length(lease_owner) BETWEEN 1 AND 128
  ),
  lease_expires_at timestamptz(3),
  last_attempt_at timestamptz(3),
  completed_at timestamptz(3),
  idempotency_key text NOT NULL CHECK (
    char_length(idempotency_key) BETWEEN 1 AND 128
    AND octet_length(idempotency_key) <= 256
    AND btrim(idempotency_key) = idempotency_key
  ),
  last_error_code text CHECK (
    last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{2,64}$'
  ),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 4096
  ),
  CONSTRAINT uq_bg_jobs_user_idempotency UNIQUE (user_id, idempotency_key),
  CONSTRAINT fk_bg_jobs_owner_resource FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources(user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_bg_jobs_attempts_bound CHECK (attempt_count <= max_attempts),
  CONSTRAINT chk_bg_jobs_state_consistency CHECK (
    (
      status = 'queued'
      AND lease_token IS NULL
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NULL
    )
    OR (
      status = 'running'
      AND lease_token IS NOT NULL
      AND lease_owner IS NOT NULL
      AND lease_expires_at IS NOT NULL
      AND last_attempt_at IS NOT NULL
      AND attempt_count >= 1
      AND completed_at IS NULL
    )
    OR (
      status = 'succeeded'
      AND lease_token IS NULL
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND last_attempt_at IS NOT NULL
      AND attempt_count >= 1
      AND completed_at IS NOT NULL
    )
    OR (
      status = 'dead_letter'
      AND lease_token IS NULL
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NOT NULL
      AND last_error_code IS NOT NULL
    )
    OR (
      status = 'cancelled'
      AND lease_token IS NULL
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND completed_at IS NOT NULL
    )
  )
);

-- Deterministic partial index for due queued job selection (`FOR UPDATE SKIP LOCKED`).
CREATE INDEX IF NOT EXISTS ix_bg_jobs_claim_due
  ON app.background_jobs (run_at ASC, created_at ASC, id ASC)
  WHERE status = 'queued';

-- Partial index for reclaiming expired leases quickly without scanning terminal rows.
CREATE INDEX IF NOT EXISTS ix_bg_jobs_expired_lease
  ON app.background_jobs (lease_expires_at ASC, id ASC)
  WHERE status = 'running';

-- Owner-scoped lookups and efficient ON DELETE CASCADE on app.users(id).
CREATE INDEX IF NOT EXISTS ix_bg_jobs_user_status_created
  ON app.background_jobs (user_id, status, created_at DESC, id DESC);

-- Composite resource FK cascade & resource-scoped job queries.
CREATE INDEX IF NOT EXISTS ix_bg_jobs_resource
  ON app.background_jobs (user_id, resource_id)
  WHERE resource_id IS NOT NULL;

-- Bounded terminal-job retention cleanup ordered oldest-completed first.
CREATE INDEX IF NOT EXISTS ix_bg_jobs_terminal_retention
  ON app.background_jobs (completed_at ASC, id ASC)
  WHERE status IN ('succeeded', 'dead_letter', 'cancelled');

ALTER TABLE app.background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.background_jobs FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app.background_jobs FROM PUBLIC;

-- Application runtime role policies & column-restricted grants (fail-closed per database).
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
    EXECUTE format('REVOKE ALL ON TABLE app.background_jobs FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON TABLE app.background_jobs TO %I', app_role);
    EXECUTE format('GRANT UPDATE (status, completed_at, updated_at) ON TABLE app.background_jobs TO %I', app_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_select ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_insert ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_cancel ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_delete ON app.background_jobs';

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_app_select ON app.background_jobs
      FOR SELECT TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_app_insert ON app.background_jobs
      FOR INSERT TO %I
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND status = 'queued'
        AND attempt_count = 0
        AND lease_token IS NULL
        AND lease_owner IS NULL
        AND lease_expires_at IS NULL
        AND last_attempt_at IS NULL
        AND completed_at IS NULL
        AND last_error_code IS NULL
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_app_cancel ON app.background_jobs
      FOR UPDATE TO %I
      USING (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND status = 'queued'
      )
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND status = 'cancelled'
        AND lease_token IS NULL
        AND lease_owner IS NULL
        AND lease_expires_at IS NULL
        AND completed_at IS NOT NULL
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_app_delete ON app.background_jobs
      FOR DELETE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.background_jobs FROM %I', worker_role);
    EXECUTE format('GRANT SELECT, DELETE ON TABLE app.background_jobs TO %I', worker_role);
    EXECUTE format(
      'GRANT UPDATE (status, run_at, updated_at, attempt_count, lease_token, lease_owner, lease_expires_at, last_attempt_at, completed_at, last_error_code) ON TABLE app.background_jobs TO %I',
      worker_role
    );
    EXECUTE format('GRANT SELECT ON TABLE app.foundation_metadata TO %I', worker_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_worker_select ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_worker_update ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_worker_delete ON app.background_jobs';

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_worker_select ON app.background_jobs
      FOR SELECT TO %I
      USING (true)$p$, worker_role);

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_worker_update ON app.background_jobs
      FOR UPDATE TO %I
      USING (true)
      WITH CHECK (true)$p$, worker_role);

    EXECUTE format($p$CREATE POLICY pol_bg_jobs_worker_delete ON app.background_jobs
      FOR DELETE TO %I
      USING (status IN ('succeeded', 'dead_letter', 'cancelled'))$p$, worker_role);
  END IF;
END
$$;

-- Advance readiness marker to Stage 08 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-08', applied_at = now()
WHERE id = 1;

-- Down Migration
-- WARNING: Rolling back Stage 08 drops `app.background_jobs` and permanently discards
-- all queued, running, and terminal background job records.
UPDATE app.foundation_metadata
SET stage_version = 'stage-07', applied_at = now()
WHERE id = 1;

DROP TABLE IF EXISTS app.background_jobs;
