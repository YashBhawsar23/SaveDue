-- Up Migration
-- Stage 10: AI enrichment, provenance, user AI consent preference, and durable
-- PostgreSQL global/per-user AI budget reservation.
-- Strictly additive; migrations 0001 through 0010 remain byte-for-byte unchanged.

-- 1. Opt-in AI enrichment preference on existing RLS-protected app.user_preferences.
ALTER TABLE app.user_preferences
  ADD COLUMN IF NOT EXISTS ai_enrichment_enabled boolean NOT NULL DEFAULT false;

-- 2. Separate AI enrichment table preserving user-authored app.resources and
--    Stage 09 app.resource_extractions completely untouched.
CREATE TABLE IF NOT EXISTS app.resource_enrichments (
  resource_id uuid PRIMARY KEY,
  user_id text NOT NULL,
  enrichment_id uuid NOT NULL DEFAULT gen_random_uuid(),
  enrichment_status text NOT NULL DEFAULT 'not_requested' CHECK (
    enrichment_status IN (
      'disabled',
      'not_requested',
      'queued',
      'processing',
      'completed',
      'failed',
      'quota_limited'
    )
  ),
  generation integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  source_extraction_generation integer NOT NULL DEFAULT 1 CHECK (source_extraction_generation >= 1),
  provider text CHECK (provider IS NULL OR char_length(provider) BETWEEN 1 AND 32),
  model text CHECK (model IS NULL OR char_length(model) BETWEEN 1 AND 128),
  prompt_version text CHECK (prompt_version IS NULL OR char_length(prompt_version) BETWEEN 1 AND 32),
  schema_version text CHECK (schema_version IS NULL OR char_length(schema_version) BETWEEN 1 AND 32),
  is_synthetic boolean NOT NULL DEFAULT false,
  suggested_title text CHECK (suggested_title IS NULL OR char_length(suggested_title) <= 300),
  summary text CHECK (summary IS NULL OR char_length(summary) <= 1000),
  purpose text CHECK (
    purpose IS NULL OR purpose IN (
      'article',
      'job_posting',
      'course',
      'tool',
      'documentation',
      'research',
      'event',
      'product',
      'reference',
      'other'
    )
  ),
  purpose_detail text CHECK (purpose_detail IS NULL OR char_length(purpose_detail) <= 240),
  category_suggestions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(category_suggestions) = 'array'),
  tag_suggestions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tag_suggestions) = 'array'),
  next_actions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(next_actions) = 'array'),
  deadline_candidates jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(deadline_candidates) = 'array'),
  uncertainty_notes jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(uncertainty_notes) = 'array'),
  suggestion_reviews jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(suggestion_reviews) = 'object'),
  last_error_code text CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 64),
  active_job_id uuid,
  requested_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp()),
  CONSTRAINT fk_res_enr_resource_owner
    FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources (user_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_res_enr_user
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ix_res_enr_user_status
  ON app.resource_enrichments (user_id, enrichment_status);

CREATE INDEX IF NOT EXISTS ix_res_enr_active_job
  ON app.resource_enrichments (active_job_id)
  WHERE active_job_id IS NOT NULL;

ALTER TABLE app.resource_enrichments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.resource_enrichments FORCE ROW LEVEL SECURITY;

-- 3. Durable global & per-user AI usage budget ledger (zero prompt/content/URL storage).
CREATE TABLE IF NOT EXISTS app.ai_usage_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  window_kind text NOT NULL CHECK (window_kind IN ('global_minute', 'global_day', 'user_day')),
  window_key text NOT NULL CHECK (char_length(window_key) BETWEEN 4 AND 128),
  reserved_count integer NOT NULL DEFAULT 0 CHECK (reserved_count >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT uq_ai_usage_ledger_window UNIQUE (window_kind, window_key)
);

CREATE INDEX IF NOT EXISTS ix_ai_usage_ledger_expires_at
  ON app.ai_usage_ledger (expires_at);

ALTER TABLE app.ai_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ai_usage_ledger FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app.resource_enrichments FROM PUBLIC;
REVOKE ALL ON TABLE app.ai_usage_ledger FROM PUBLIC;

-- 4. Narrow SECURITY DEFINER global capacity admission for app_role (returns boolean only).
CREATE OR REPLACE FUNCTION app.admit_enrichment_capacity(p_global_max integer)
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
  PERFORM pg_catalog.pg_advisory_xact_lock(910001002);
  SELECT pg_catalog.count(*) INTO pending_count
  FROM app.background_jobs
  WHERE job_type = 'resource.enrich'
    AND status IN ('queued', 'running');
  RETURN pending_count < p_global_max;
END;
$$;

REVOKE ALL ON FUNCTION app.admit_enrichment_capacity(integer) FROM PUBLIC;

-- 5. Narrow SECURITY DEFINER atomic AI budget reservation for worker_role.
--    Uses SHA-256 hashed user bucket keys so no raw user_id is stored in the ledger.
--    Reserves all 3 buckets atomically under a transaction-scoped advisory lock
--    BEFORE dispatching any external AI request.
CREATE OR REPLACE FUNCTION app.reserve_ai_budget(
  p_user_id text,
  p_global_rpm integer,
  p_global_rpd integer,
  p_user_rpd integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  now_ts timestamptz := pg_catalog.clock_timestamp();
  min_key text := pg_catalog.to_char(now_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');
  day_key text := pg_catalog.to_char(now_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  user_day_key text := 'u:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(p_user_id, ''), 'UTF8')), 'hex') || ':' || day_key;
  cur_rpm integer := 0;
  cur_rpd integer := 0;
  cur_user integer := 0;
BEGIN
  IF p_user_id IS NULL OR pg_catalog.btrim(p_user_id) = '' THEN
    RETURN 'user_daily_limit';
  END IF;
  IF p_global_rpm <= 0 THEN RETURN 'global_rpm_limit'; END IF;
  IF p_global_rpd <= 0 THEN RETURN 'global_rpd_limit'; END IF;
  IF p_user_rpd <= 0 THEN RETURN 'user_daily_limit'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(910001001);

  SELECT reserved_count INTO cur_rpm
  FROM app.ai_usage_ledger
  WHERE window_kind = 'global_minute' AND window_key = min_key;
  IF COALESCE(cur_rpm, 0) >= p_global_rpm THEN
    RETURN 'global_rpm_limit';
  END IF;

  SELECT reserved_count INTO cur_rpd
  FROM app.ai_usage_ledger
  WHERE window_kind = 'global_day' AND window_key = day_key;
  IF COALESCE(cur_rpd, 0) >= p_global_rpd THEN
    RETURN 'global_rpd_limit';
  END IF;

  SELECT reserved_count INTO cur_user
  FROM app.ai_usage_ledger
  WHERE window_kind = 'user_day' AND window_key = user_day_key;
  IF COALESCE(cur_user, 0) >= p_user_rpd THEN
    RETURN 'user_daily_limit';
  END IF;

  INSERT INTO app.ai_usage_ledger (window_kind, window_key, reserved_count, created_at, expires_at)
  VALUES ('global_minute', min_key, 1, now_ts, now_ts + interval '2 minutes')
  ON CONFLICT (window_kind, window_key) DO UPDATE
    SET reserved_count = app.ai_usage_ledger.reserved_count + 1;

  INSERT INTO app.ai_usage_ledger (window_kind, window_key, reserved_count, created_at, expires_at)
  VALUES ('global_day', day_key, 1, now_ts, now_ts + interval '35 days')
  ON CONFLICT (window_kind, window_key) DO UPDATE
    SET reserved_count = app.ai_usage_ledger.reserved_count + 1;

  INSERT INTO app.ai_usage_ledger (window_kind, window_key, reserved_count, created_at, expires_at)
  VALUES ('user_day', user_day_key, 1, now_ts, now_ts + interval '35 days')
  ON CONFLICT (window_kind, window_key) DO UPDATE
    SET reserved_count = app.ai_usage_ledger.reserved_count + 1;

  RETURN 'admitted';
END;
$$;

REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM PUBLIC;

-- 6. Bounded retention cleanup for expired ledger buckets (worker cleanup mode).
CREATE OR REPLACE FUNCTION app.cleanup_ai_usage_ledger(p_batch_size integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  deleted_count integer;
  safe_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 500), 5000));
BEGIN
  WITH expired AS (
    SELECT id FROM app.ai_usage_ledger
    WHERE expires_at <= pg_catalog.clock_timestamp()
    ORDER BY expires_at ASC
    LIMIT safe_limit
  )
  DELETE FROM app.ai_usage_ledger l
  USING expired e
  WHERE l.id = e.id;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION app.cleanup_ai_usage_ledger(integer) FROM PUBLIC;

-- 7. Policies & least-privilege grants (fail-closed per database).
DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  -- Expand migrator capacity SELECT policy strictly for live extract + enrich jobs.
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_capacity_select ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_capacity_select ON app.background_jobs
    FOR SELECT TO %I
    USING (job_type IN ('resource.extract', 'resource.enrich') AND status IN ('queued', 'running'))$p$, current_user);

  -- Narrow RLS policy allowing reserve_ai_budget / cleanup_ai_usage_ledger owner to operate on ledger.
  EXECUTE 'DROP POLICY IF EXISTS pol_ai_usage_ledger_owner ON app.ai_usage_ledger';
  EXECUTE format($p$CREATE POLICY pol_ai_usage_ledger_owner ON app.ai_usage_ledger
    FOR ALL TO %I
    USING (true)
    WITH CHECK (true)$p$, current_user);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.admit_enrichment_capacity(integer) TO %I', app_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM %I', app_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.cleanup_ai_usage_ledger(integer) FROM %I', app_role);

    -- app_role cannot forge AI result columns (provider, model, summary, suggestions, completed_at, is_synthetic)!
    EXECUTE format('REVOKE ALL ON TABLE app.resource_enrichments FROM %I', app_role);
    EXECUTE format('GRANT SELECT, DELETE ON TABLE app.resource_enrichments TO %I', app_role);
    EXECUTE format(
      'GRANT INSERT (resource_id, user_id, enrichment_id, enrichment_status, generation, source_extraction_generation, last_error_code, active_job_id, requested_at, updated_at) ON TABLE app.resource_enrichments TO %I',
      app_role
    );
    EXECUTE format(
      'GRANT UPDATE (enrichment_id, enrichment_status, generation, source_extraction_generation, suggestion_reviews, last_error_code, active_job_id, requested_at, updated_at) ON TABLE app.resource_enrichments TO %I',
      app_role
    );

    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_app_select ON app.resource_enrichments';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_app_insert ON app.resource_enrichments';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_app_update ON app.resource_enrichments';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_app_delete ON app.resource_enrichments';

    EXECUTE format($p$CREATE POLICY pol_res_enr_app_select ON app.resource_enrichments
      FOR SELECT TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_enr_app_insert ON app.resource_enrichments
      FOR INSERT TO %I
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND enrichment_status IN ('disabled', 'not_requested', 'queued', 'quota_limited')
        AND provider IS NULL
        AND model IS NULL
        AND summary IS NULL
        AND suggested_title IS NULL
        AND completed_at IS NULL
        AND is_synthetic = false
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_enr_app_update ON app.resource_enrichments
      FOR UPDATE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND enrichment_status IN ('disabled', 'not_requested', 'queued', 'completed', 'failed', 'quota_limited')
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_enr_app_delete ON app.resource_enrichments
      FOR DELETE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.cleanup_ai_usage_ledger(integer) TO %I', worker_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.admit_enrichment_capacity(integer) FROM %I', worker_role);

    -- Narrow column-restricted SELECT on app.user_preferences ONLY for actively leased enrich jobs.
    EXECUTE format('GRANT SELECT (user_id, ai_enrichment_enabled) ON TABLE app.user_preferences TO %I', worker_role);
    EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_worker_enrich_select ON app.user_preferences';
    EXECUTE format($p$CREATE POLICY pol_user_prefs_worker_enrich_select ON app.user_preferences
      FOR SELECT TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = user_preferences.user_id
            AND j.job_type = 'resource.enrich'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);

    -- Extend worker SELECT on app.resource_extractions strictly to leased resource.enrich jobs too.
    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_worker_select ON app.resource_extractions';
    EXECUTE format($p$CREATE POLICY pol_res_ext_worker_select ON app.resource_extractions
      FOR SELECT TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resource_extractions.user_id
            AND j.resource_id = resource_extractions.resource_id
            AND j.job_type IN ('resource.extract', 'resource.enrich')
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);

    -- Worker permissions on app.resource_enrichments: SELECT + result UPDATE only (never INSERT/DELETE/suggestion_reviews).
    EXECUTE format('REVOKE ALL ON TABLE app.resource_enrichments FROM %I', worker_role);
    EXECUTE format('GRANT SELECT ON TABLE app.resource_enrichments TO %I', worker_role);
    EXECUTE format(
      'GRANT UPDATE (enrichment_status, provider, model, prompt_version, schema_version, is_synthetic, suggested_title, summary, purpose, purpose_detail, category_suggestions, tag_suggestions, next_actions, deadline_candidates, uncertainty_notes, last_error_code, started_at, completed_at, updated_at) ON TABLE app.resource_enrichments TO %I',
      worker_role
    );

    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_worker_select ON app.resource_enrichments';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_worker_update ON app.resource_enrichments';

    EXECUTE format($p$CREATE POLICY pol_res_enr_worker_select ON app.resource_enrichments
      FOR SELECT TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resource_enrichments.user_id
            AND j.resource_id = resource_enrichments.resource_id
            AND j.job_type = 'resource.enrich'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);

    EXECUTE format($p$CREATE POLICY pol_res_enr_worker_update ON app.resource_enrichments
      FOR UPDATE TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resource_enrichments.user_id
            AND j.resource_id = resource_enrichments.resource_id
            AND j.job_type = 'resource.enrich'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )
      WITH CHECK (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resource_enrichments.user_id
            AND j.resource_id = resource_enrichments.resource_id
            AND j.job_type = 'resource.enrich'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);
  END IF;
END
$$;

-- Advance readiness marker to Stage 10 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-10'
WHERE id = 1;

-- Down Migration
-- Reverts Stage 10 AI enrichment schema cleanly while preserving all Stage 01-09 data.
UPDATE app.foundation_metadata
SET stage_version = 'stage-09'
WHERE id = 1;

DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.user_preferences FROM %I', worker_role);
    EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_worker_enrich_select ON app.user_preferences';

    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_worker_select ON app.resource_extractions';
    EXECUTE format($p$CREATE POLICY pol_res_ext_worker_select ON app.resource_extractions
      FOR SELECT TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resource_extractions.user_id
            AND j.resource_id = resource_extractions.resource_id
            AND j.job_type = 'resource.extract'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);

    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.cleanup_ai_usage_ledger(integer) FROM %I', worker_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE ALL ON FUNCTION app.admit_enrichment_capacity(integer) FROM %I', app_role);
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_capacity_select ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_capacity_select ON app.background_jobs
    FOR SELECT TO %I
    USING (job_type = 'resource.extract' AND status IN ('queued', 'running'))$p$, current_user);
END
$$;

DROP FUNCTION IF EXISTS app.cleanup_ai_usage_ledger(integer);
DROP FUNCTION IF EXISTS app.reserve_ai_budget(text, integer, integer, integer);
DROP FUNCTION IF EXISTS app.admit_enrichment_capacity(integer);

DROP TABLE IF EXISTS app.ai_usage_ledger;
DROP TABLE IF EXISTS app.resource_enrichments;

ALTER TABLE app.user_preferences
  DROP COLUMN IF EXISTS ai_enrichment_enabled;
