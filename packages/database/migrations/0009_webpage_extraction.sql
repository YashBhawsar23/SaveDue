-- Up Migration
-- Stage 09: Owner-isolated webpage extraction results (`app.resource_extractions`).
-- Strictly additive; migrations 0001 through 0008 remain byte-for-byte unchanged.
--
-- Security & least-privilege design:
-- - Owned by the migration role (`saved_resources_migrator` / `saved_resources_test_migrator`).
-- - Row-Level Security is ENABLED and FORCED on `app.resource_extractions`.
-- - Zero SECURITY DEFINER functions are introduced.
-- - Composite FK `(user_id, resource_id) -> app.resources(user_id, id) ON DELETE CASCADE`
--   guarantees owner consistency and atomic cleanup on resource/account deletion.
-- - Application runtime roles (`saved_resources_app` / `saved_resources_test_app`) can
--   SELECT/DELETE their own rows and INSERT/UPDATE only scheduling/consent columns with
--   `extraction_status IN ('not_requested', 'queued')` and NULL extracted result columns —
--   they CANNOT forge trusted extracted metadata or readable text.
-- - Worker roles (`saved_resources_worker` / `saved_resources_test_worker`) receive:
--     1. Column-restricted `SELECT (id, user_id, normalised_url)` on `app.resources`
--        scoped by RLS to rows that have an active, unexpired `running` `resource.extract`
--        job in `app.background_jobs` (zero access to user titles, descriptions, notes,
--        categories, tags, or unrelated resources).
--     2. `SELECT` and column-restricted result `UPDATE` on `app.resource_extractions`
--        scoped by RLS to rows with an active, unexpired `running` `resource.extract` job
--        (cannot INSERT, DELETE, or mutate `user_id`, `resource_id`, `generation`,
--        `allow_query_params`, or `source_had_query`).
-- - Advances `app.foundation_metadata.stage_version` to `'stage-09'`.

CREATE TABLE IF NOT EXISTS app.resource_extractions (
  resource_id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  extraction_status text NOT NULL DEFAULT 'not_requested' CHECK (
    extraction_status IN ('not_requested', 'queued', 'processing', 'extracted', 'limited', 'failed')
  ),
  generation integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  source_host text CHECK (
    source_host IS NULL OR char_length(source_host) BETWEEN 1 AND 253
  ),
  source_had_query boolean NOT NULL DEFAULT false,
  allow_query_params boolean NOT NULL DEFAULT false,
  extracted_title text CHECK (
    extracted_title IS NULL OR char_length(extracted_title) BETWEEN 1 AND 300
  ),
  extracted_description text CHECK (
    extracted_description IS NULL OR char_length(extracted_description) BETWEEN 1 AND 1000
  ),
  site_name text CHECK (
    site_name IS NULL OR char_length(site_name) BETWEEN 1 AND 200
  ),
  language text CHECK (
    language IS NULL OR char_length(language) BETWEEN 1 AND 32
  ),
  readable_text text CHECK (
    readable_text IS NULL
    OR (char_length(readable_text) <= 50000 AND octet_length(readable_text) <= 65536)
  ),
  content_length_bytes integer CHECK (
    content_length_bytes IS NULL OR content_length_bytes >= 0
  ),
  word_count integer CHECK (
    word_count IS NULL OR word_count >= 0
  ),
  http_status integer CHECK (
    http_status IS NULL OR http_status BETWEEN 100 AND 599
  ),
  last_error_code text CHECK (
    last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{2,64}$'
  ),
  active_job_id uuid,
  requested_at timestamptz(3),
  started_at timestamptz(3),
  extracted_at timestamptz(3),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT uq_res_ext_user_resource UNIQUE (user_id, resource_id),
  CONSTRAINT fk_res_ext_owner_resource FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources(user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_res_ext_extracted_ts CHECK (
    extraction_status <> 'extracted' OR extracted_at IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS ix_res_ext_user_status
  ON app.resource_extractions (user_id, extraction_status);

CREATE INDEX IF NOT EXISTS ix_res_ext_active_job
  ON app.resource_extractions (active_job_id)
  WHERE active_job_id IS NOT NULL;

ALTER TABLE app.resource_extractions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.resource_extractions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app.resource_extractions FROM PUBLIC;

-- Policy setup (fail-closed per database identity).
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
    EXECUTE format('REVOKE ALL ON TABLE app.resource_extractions FROM %I', app_role);
    EXECUTE format('GRANT SELECT, DELETE ON TABLE app.resource_extractions TO %I', app_role);
    EXECUTE format(
      'GRANT INSERT (resource_id, user_id, extraction_status, generation, source_host, source_had_query, allow_query_params, last_error_code, active_job_id, requested_at, updated_at) ON TABLE app.resource_extractions TO %I',
      app_role
    );
    EXECUTE format(
      'GRANT UPDATE (extraction_status, generation, source_host, source_had_query, allow_query_params, last_error_code, active_job_id, requested_at, started_at, updated_at) ON TABLE app.resource_extractions TO %I',
      app_role
    );

    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_app_select ON app.resource_extractions';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_app_insert ON app.resource_extractions';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_app_update ON app.resource_extractions';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_app_delete ON app.resource_extractions';

    EXECUTE format($p$CREATE POLICY pol_res_ext_app_select ON app.resource_extractions
      FOR SELECT TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_ext_app_insert ON app.resource_extractions
      FOR INSERT TO %I
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND extraction_status IN ('not_requested', 'queued')
        AND extracted_title IS NULL
        AND extracted_description IS NULL
        AND site_name IS NULL
        AND language IS NULL
        AND readable_text IS NULL
        AND content_length_bytes IS NULL
        AND word_count IS NULL
        AND http_status IS NULL
        AND extracted_at IS NULL
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_ext_app_update ON app.resource_extractions
      FOR UPDATE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
      WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')
        AND extraction_status IN ('not_requested', 'queued')
      )$p$, app_role);

    EXECUTE format($p$CREATE POLICY pol_res_ext_app_delete ON app.resource_extractions
      FOR DELETE TO %I
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$p$, app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    -- Minimum column-restricted SELECT on app.resources ONLY for actively leased extraction jobs.
    EXECUTE format('GRANT SELECT (id, user_id, normalised_url) ON TABLE app.resources TO %I', worker_role);
    EXECUTE 'DROP POLICY IF EXISTS pol_resources_worker_select_for_job ON app.resources';
    EXECUTE format($p$CREATE POLICY pol_resources_worker_select_for_job ON app.resources
      FOR SELECT TO %I
      USING (
        EXISTS (
          SELECT 1
          FROM app.background_jobs j
          WHERE j.user_id = resources.user_id
            AND j.resource_id = resources.id
            AND j.job_type = 'resource.extract'
            AND j.status = 'running'
            AND j.lease_expires_at > clock_timestamp()
        )
      )$p$, worker_role);

    -- Worker permissions on app.resource_extractions: SELECT + column-restricted UPDATE only.
    EXECUTE format('REVOKE ALL ON TABLE app.resource_extractions FROM %I', worker_role);
    EXECUTE format('GRANT SELECT ON TABLE app.resource_extractions TO %I', worker_role);
    EXECUTE format(
      'GRANT UPDATE (extraction_status, source_host, extracted_title, extracted_description, site_name, language, readable_text, content_length_bytes, word_count, http_status, last_error_code, started_at, extracted_at, updated_at) ON TABLE app.resource_extractions TO %I',
      worker_role
    );

    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_worker_select ON app.resource_extractions';
    EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_worker_update ON app.resource_extractions';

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

    EXECUTE format($p$CREATE POLICY pol_res_ext_worker_update ON app.resource_extractions
      FOR UPDATE TO %I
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
      )
      WITH CHECK (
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
  END IF;
END
$$;

-- Advance readiness marker to Stage 09 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-09', applied_at = now()
WHERE id = 1;

-- Down Migration
-- WARNING: Rolling back Stage 09 drops `app.resource_extractions` and revokes worker
-- column SELECT on `app.resources`, permanently discarding stored extraction results.
UPDATE app.foundation_metadata
SET stage_version = 'stage-08', applied_at = now()
WHERE id = 1;

DO $$
DECLARE
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE 'DROP POLICY IF EXISTS pol_resources_worker_select_for_job ON app.resources';
    EXECUTE format('REVOKE SELECT ON TABLE app.resources FROM %I', worker_role);
  END IF;
END
$$;

DROP TABLE IF EXISTS app.resource_extractions;
