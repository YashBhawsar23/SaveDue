-- Up Migration
-- Stage 08-R: Additive idempotency schedule columns & tightened app runtime privileges.
-- Preserves migrations 0001 through 0007 byte-for-byte.
--
-- Design notes:
-- - Legacy pre-0008 rows keep request_schedule_kind = NULL and requested_run_at = NULL
--   (never fabricating historical original enqueue scheduling intent).
-- - Newly enqueued rows explicitly record:
--     * ('immediate', NULL) when runAt is omitted
--     * ('scheduled', <truncated runAt ms>) when runAt is explicitly provided
-- - Neither app nor worker role receives UPDATE privilege on these columns.
-- - Direct DELETE on app.background_jobs is revoked from app runtime roles because
--   resource/account deletion cascades execute as the table owner and user cancellation
--   uses the restricted queued -> cancelled UPDATE policy.
-- - Readiness marker remains 'stage-08'.

ALTER TABLE app.background_jobs
  ADD COLUMN IF NOT EXISTS requested_run_at timestamptz(3),
  ADD COLUMN IF NOT EXISTS request_schedule_kind text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_bg_jobs_req_schedule'
      AND conrelid = 'app.background_jobs'::regclass
  ) THEN
    ALTER TABLE app.background_jobs
      ADD CONSTRAINT chk_bg_jobs_req_schedule CHECK (
        request_schedule_kind IS NULL
        OR (request_schedule_kind = 'immediate' AND requested_run_at IS NULL)
        OR (request_schedule_kind = 'scheduled' AND requested_run_at IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_bg_jobs_req_schedule_kind'
      AND conrelid = 'app.background_jobs'::regclass
  ) THEN
    ALTER TABLE app.background_jobs
      ADD CONSTRAINT chk_bg_jobs_req_schedule_kind CHECK (
        request_schedule_kind IS NULL
        OR request_schedule_kind IN ('immediate', 'scheduled')
      );
  END IF;
END
$$;

-- Tighten app runtime role: revoke direct DELETE (FK cascades run as table owner;
-- user cancellation uses the column-restricted queued -> cancelled UPDATE policy).
DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE DELETE ON TABLE app.background_jobs FROM %I', app_role);
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_delete ON app.background_jobs';
  END IF;
END
$$;

-- Down Migration
-- Reverts ONLY Stage 08-R additive columns/constraints and restores app DELETE policy from 0007.
-- Preserves all existing queue rows and keeps readiness marker at 'stage-08'.
DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('GRANT DELETE ON TABLE app.background_jobs TO %I', app_role);
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_app_delete ON app.background_jobs';
    EXECUTE format($p$CREATE POLICY pol_bg_jobs_app_delete ON app.background_jobs
      FOR DELETE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);
  END IF;
END
$$;

ALTER TABLE app.background_jobs
  DROP CONSTRAINT IF EXISTS chk_bg_jobs_req_schedule,
  DROP CONSTRAINT IF EXISTS chk_bg_jobs_req_schedule_kind,
  DROP COLUMN IF EXISTS request_schedule_kind,
  DROP COLUMN IF EXISTS requested_run_at;
