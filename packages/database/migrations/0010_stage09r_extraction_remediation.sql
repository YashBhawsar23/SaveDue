-- Up Migration
-- Stage 09-R: Independent review remediation.
-- Strictly additive; migrations 0001 through 0009 remain byte-for-byte unchanged.
-- Readiness marker remains 'stage-09' (this is Stage 09-R remediation, not Stage 10).
--
-- Changes:
-- 1. Adds `consent_url_sha256` to `app.resource_extractions` so explicit owner
--    consent for query-bearing URLs is cryptographically bound to the exact
--    fragment-stripped URL confirmed by the user (cannot carry over to an edited URL).
-- 2. Adds narrowly scoped `app.admit_extraction_capacity(p_global_max integer)`
--    SECURITY DEFINER function to enforce GLOBAL_MAX_PENDING_JOBS concurrency-safely
--    across users and API replicas using a transaction-scoped advisory lock WITHOUT
--    granting app runtime roles visibility into other users' background jobs.
--    Returns boolean ONLY (no exact cross-user queue depth disclosure).

ALTER TABLE app.resource_extractions
  ADD COLUMN IF NOT EXISTS consent_url_sha256 text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_res_ext_consent_url_sha256'
      AND conrelid = 'app.resource_extractions'::regclass
  ) THEN
    ALTER TABLE app.resource_extractions
      ADD CONSTRAINT chk_res_ext_consent_url_sha256 CHECK (
        consent_url_sha256 IS NULL OR consent_url_sha256 ~ '^[0-9a-f]{64}$'
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.admit_extraction_capacity(p_global_max integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  pending_count bigint;
BEGIN
  IF p_global_max IS NULL OR p_global_max <= 0 THEN
    RETURN false;
  END IF;
  -- Transaction-scoped advisory lock serializes global capacity admission across
  -- concurrent API transactions, users, and replicas. Automatically released on
  -- commit or rollback; zero counter drift on crashes, deletions, or cleanup.
  PERFORM pg_catalog.pg_advisory_xact_lock(909001001);
  SELECT pg_catalog.count(*) INTO pending_count
  FROM app.background_jobs
  WHERE job_type = 'resource.extract'
    AND status IN ('queued', 'running');
  RETURN pending_count < p_global_max;
END;
$$;

REVOKE ALL ON FUNCTION app.admit_extraction_capacity(integer) FROM PUBLIC;

DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  -- Narrow SELECT policy strictly allowing the SECURITY DEFINER function owner
  -- (when table has FORCE ROW LEVEL SECURITY and owner lacks BYPASSRLS) to count
  -- live queued/running extraction jobs ONLY — zero BYPASSRLS, zero superuser.
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_capacity_select ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_capacity_select ON app.background_jobs
    FOR SELECT TO %I
    USING (job_type = 'resource.extract' AND status IN ('queued', 'running'))$p$, current_user);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.admit_extraction_capacity(integer) TO %I', app_role);
    EXECUTE format(
      'GRANT INSERT (consent_url_sha256) ON TABLE app.resource_extractions TO %I',
      app_role
    );
    EXECUTE format(
      'GRANT UPDATE (consent_url_sha256) ON TABLE app.resource_extractions TO %I',
      app_role
    );
  END IF;

  -- Explicitly ensure worker role cannot call admission function.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON FUNCTION app.admit_extraction_capacity(integer) FROM %I', worker_role);
  END IF;
END
$$;

-- Down Migration
-- Reverts Stage 09-R additive function and column while preserving Stage 09 data and marker.
DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.admit_extraction_capacity(integer) FROM %I', app_role);
  END IF;
END
$$;

DROP POLICY IF EXISTS pol_bg_jobs_migrator_capacity_select ON app.background_jobs;

DROP FUNCTION IF EXISTS app.admit_extraction_capacity(integer);

ALTER TABLE app.resource_extractions
  DROP CONSTRAINT IF EXISTS chk_res_ext_consent_url_sha256,
  DROP COLUMN IF EXISTS consent_url_sha256;
