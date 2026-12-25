-- Up Migration
-- Stage 10-R remediation (additive, reversible; migrations 0001-0011 untouched; stage_version remains 'stage-10').
-- 1. Automatic post-extraction AI enrichment state flag on app.resource_extractions (zero backfill on existing rows).
-- 2. Token-bucket window kinds on app.ai_usage_ledger ('global_tokens_minute', 'global_tokens_day').
-- 3. Narrow SECURITY DEFINER app.reserve_ai_budget_v2() enforcing atomic request + token budgets
--    with clock_timestamp() evaluated strictly AFTER acquiring advisory lock 910001001.
-- 4. Narrow SECURITY DEFINER app.schedule_auto_enrichment() and app.reconcile_auto_enrichments()
--    enabling worker-triggered automatic enrichment scheduling WITHOUT granting broad INSERT rights
--    on app.background_jobs or app.resource_enrichments.

-- 1. Track pending automatic enrichment evaluation for newly extracted resources only.
ALTER TABLE app.resource_extractions
  ADD COLUMN IF NOT EXISTS auto_enrichment_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_enrichment_checked_gen integer NOT NULL DEFAULT 0 CHECK (auto_enrichment_checked_gen >= 0);

-- 2. Extend app.ai_usage_ledger window_kind CHECK constraint to include global token buckets.
ALTER TABLE app.ai_usage_ledger
  DROP CONSTRAINT IF EXISTS ai_usage_ledger_window_kind_check;

ALTER TABLE app.ai_usage_ledger
  ADD CONSTRAINT ai_usage_ledger_window_kind_check
  CHECK (window_kind IN (
    'global_minute',
    'global_day',
    'user_day',
    'global_tokens_minute',
    'global_tokens_day'
  ));

-- 3. Atomic request + token budget reservation (worker_role only).
--    Evaluates clock_timestamp() strictly AFTER acquiring pg_advisory_xact_lock(910001001)
--    so quota windows are authoritative under concurrent worker contention.
--    Never refunds reservations when external provider outcome is uncertain.
CREATE OR REPLACE FUNCTION app.reserve_ai_budget_v2(
  p_user_id text,
  p_global_rpm integer,
  p_global_rpd integer,
  p_user_rpd integer,
  p_global_tpm integer,
  p_global_tpd integer,
  p_estimated_tokens integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  now_ts timestamptz;
  min_key text;
  day_key text;
  user_day_key text;
  cur_rpm integer := 0;
  cur_rpd integer := 0;
  cur_user integer := 0;
  cur_tpm integer := 0;
  cur_tpd integer := 0;
  tok_cost integer := GREATEST(1, COALESCE(p_estimated_tokens, 0));
BEGIN
  IF p_user_id IS NULL OR pg_catalog.btrim(p_user_id) = '' THEN
    RETURN 'user_daily_limit';
  END IF;
  IF p_global_rpm <= 0 THEN RETURN 'global_rpm_limit'; END IF;
  IF p_global_rpd <= 0 THEN RETURN 'global_rpd_limit'; END IF;
  IF p_user_rpd <= 0 THEN RETURN 'user_daily_limit'; END IF;
  IF p_global_tpm <= 0 THEN RETURN 'global_tpm_limit'; END IF;
  IF p_global_tpd <= 0 THEN RETURN 'global_tpd_limit'; END IF;
  IF tok_cost > p_global_tpm THEN RETURN 'global_tpm_limit'; END IF;
  IF tok_cost > p_global_tpd THEN RETURN 'global_tpd_limit'; END IF;

  -- Acquire transaction-scoped advisory lock FIRST so window keys use post-lock clock time.
  PERFORM pg_catalog.pg_advisory_xact_lock(910001001);

  now_ts := pg_catalog.clock_timestamp();
  min_key := pg_catalog.to_char(now_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');
  day_key := pg_catalog.to_char(now_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  user_day_key := 'u:' || pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_user_id, 'UTF8')),
    'hex'
  ) || ':' || day_key;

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

  SELECT reserved_count INTO cur_tpm
  FROM app.ai_usage_ledger
  WHERE window_kind = 'global_tokens_minute' AND window_key = min_key;
  IF COALESCE(cur_tpm, 0) + tok_cost > p_global_tpm THEN
    RETURN 'global_tpm_limit';
  END IF;

  SELECT reserved_count INTO cur_tpd
  FROM app.ai_usage_ledger
  WHERE window_kind = 'global_tokens_day' AND window_key = day_key;
  IF COALESCE(cur_tpd, 0) + tok_cost > p_global_tpd THEN
    RETURN 'global_tpd_limit';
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

  INSERT INTO app.ai_usage_ledger (window_kind, window_key, reserved_count, created_at, expires_at)
  VALUES ('global_tokens_minute', min_key, tok_cost, now_ts, now_ts + interval '2 minutes')
  ON CONFLICT (window_kind, window_key) DO UPDATE
    SET reserved_count = app.ai_usage_ledger.reserved_count + tok_cost;

  INSERT INTO app.ai_usage_ledger (window_kind, window_key, reserved_count, created_at, expires_at)
  VALUES ('global_tokens_day', day_key, tok_cost, now_ts, now_ts + interval '35 days')
  ON CONFLICT (window_kind, window_key) DO UPDATE
    SET reserved_count = app.ai_usage_ledger.reserved_count + tok_cost;

  RETURN 'admitted';
END;
$$;

REVOKE ALL ON FUNCTION app.reserve_ai_budget_v2(text, integer, integer, integer, integer, integer, integer) FROM PUBLIC;

-- 4. Narrow SECURITY DEFINER automatic post-extraction enrichment scheduler (worker_role only).
--    Canonical lock order: app.users -> app.resources -> app.resource_extractions ->
--    app.resource_enrichments -> advisory lock 910001002 -> app.background_jobs.
--    Uses unique idempotency key `enrich:<resourceId>:x<extractionGen>:auto` so crash
--    recovery and concurrent scheduling never duplicate or conflict with URL-change retries.
--    NOTE (Stage 10-R2):
--    - Requires `auto_enrichment_pending = true` so historical rows are never backfilled.
--    - Deduplicates active/completed enrichments ONLY when `source_extraction_generation`
--      matches `p_extraction_generation` (stale jobs never suppress newer generations).
--    - Clears ALL obsolete AI output, provenance, reviews, and timestamps on replacement.
--    - Preserves `auto_enrichment_pending = true` on temporary capacity outcomes
--      (`quota_exceeded`, `queue_full`) so eligible work is not silently lost.
CREATE OR REPLACE FUNCTION app.schedule_auto_enrichment(
  p_resource_id uuid,
  p_extraction_generation integer,
  p_server_ai_available boolean,
  p_user_max_pending integer DEFAULT 10,
  p_global_max_pending integer DEFAULT 50,
  p_max_attempts integer DEFAULT 3
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_user_id text;
  v_enabled boolean;
  v_ext_status text;
  v_ext_gen integer;
  v_readable text;
  v_checked_gen integer;
  v_pending boolean;
  v_existing_enr_gen integer;
  v_existing_enr_ext_gen integer;
  v_existing_enr_status text;
  v_existing_enr_completed_at timestamptz;
  v_existing_job_status text;
  v_user_pending integer;
  v_global_pending bigint;
  v_idem_key text;
  v_existing_job_id uuid;
  v_new_job_id uuid;
  v_new_enr_id uuid;
  v_new_gen integer;
  v_now timestamptz := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
BEGIN
  IF p_resource_id IS NULL OR p_extraction_generation IS NULL OR p_extraction_generation < 1 THEN
    RETURN 'invalid';
  END IF;

  -- Locate owner without modifying anything (fail-closed if resource was deleted).
  SELECT user_id INTO v_user_id
  FROM app.resource_extractions
  WHERE resource_id = p_resource_id;
  IF v_user_id IS NULL THEN
    RETURN 'not_found';
  END IF;

  -- Canonical lock order step 1: app.users
  PERFORM 1 FROM app.users WHERE id = v_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- Canonical lock order step 2: app.resources
  PERFORM 1 FROM app.resources WHERE user_id = v_user_id AND id = p_resource_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- Canonical lock order step 3: app.resource_extractions
  SELECT extraction_status, generation, readable_text, auto_enrichment_checked_gen, auto_enrichment_pending
  INTO v_ext_status, v_ext_gen, v_readable, v_checked_gen, v_pending
  FROM app.resource_extractions
  WHERE user_id = v_user_id AND resource_id = p_resource_id
  FOR UPDATE;

  IF NOT FOUND OR v_ext_gen <> p_extraction_generation THEN
    RETURN 'stale';
  END IF;

  -- Strictly require durable pending marker so historical non-pending rows are never backfilled.
  IF NOT COALESCE(v_pending, false) THEN
    IF v_checked_gen >= p_extraction_generation THEN
      RETURN 'already_checked';
    END IF;
    RETURN 'not_pending';
  END IF;

  -- Permanent skip: server AI disabled (do not backfill if enabled later).
  IF NOT COALESCE(p_server_ai_available, false) THEN
    UPDATE app.resource_extractions
    SET auto_enrichment_pending = false,
        auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
    WHERE user_id = v_user_id AND resource_id = p_resource_id;
    RETURN 'ai_disabled';
  END IF;

  -- Permanent skip: extraction ineligible or insufficient readable text.
  IF v_ext_status NOT IN ('extracted', 'limited')
     OR v_readable IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(v_readable)) < 20 THEN
    UPDATE app.resource_extractions
    SET auto_enrichment_pending = false,
        auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
    WHERE user_id = v_user_id AND resource_id = p_resource_id;
    RETURN 'extraction_empty';
  END IF;

  -- Permanent skip: user has not opted in (enabling AI later does not backfill earlier links).
  SELECT ai_enrichment_enabled INTO v_enabled
  FROM app.user_preferences
  WHERE user_id = v_user_id;
  IF COALESCE(v_enabled, false) IS NOT TRUE THEN
    UPDATE app.resource_extractions
    SET auto_enrichment_pending = false,
        auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
    WHERE user_id = v_user_id AND resource_id = p_resource_id;
    RETURN 'consent_required';
  END IF;

  -- Canonical lock order step 4: app.resource_enrichments
  SELECT en.generation,
         en.source_extraction_generation,
         en.enrichment_status,
         en.completed_at,
         ej.status
  INTO v_existing_enr_gen,
       v_existing_enr_ext_gen,
       v_existing_enr_status,
       v_existing_enr_completed_at,
       v_existing_job_status
  FROM app.resource_enrichments en
  LEFT JOIN app.background_jobs ej
    ON ej.user_id = en.user_id AND ej.id = en.active_job_id
  WHERE en.user_id = v_user_id AND en.resource_id = p_resource_id
  FOR UPDATE OF en;

  -- Generation-aware deduplication: only match active/completed enrichments belonging
  -- to THIS exact authoritative extraction generation. Stale jobs never suppress new generations.
  IF v_existing_enr_ext_gen = p_extraction_generation THEN
    IF v_existing_enr_status IN ('queued', 'processing')
       AND v_existing_job_status IN ('queued', 'running') THEN
      UPDATE app.resource_extractions
      SET auto_enrichment_pending = false,
          auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
      WHERE user_id = v_user_id AND resource_id = p_resource_id;
      RETURN 'already_active';
    END IF;

    IF v_existing_enr_status = 'completed' AND v_existing_enr_completed_at IS NOT NULL THEN
      UPDATE app.resource_extractions
      SET auto_enrichment_pending = false,
          auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
      WHERE user_id = v_user_id AND resource_id = p_resource_id;
      RETURN 'already_completed';
    END IF;
  END IF;

  v_idem_key := 'enrich:' || p_resource_id::text || ':x' || p_extraction_generation::text || ':auto';
  SELECT id INTO v_existing_job_id
  FROM app.background_jobs
  WHERE user_id = v_user_id AND idempotency_key = v_idem_key
  LIMIT 1;
  IF v_existing_job_id IS NOT NULL THEN
    UPDATE app.resource_extractions
    SET auto_enrichment_pending = false,
        auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
    WHERE user_id = v_user_id AND resource_id = p_resource_id;
    RETURN 'already_scheduled';
  END IF;

  -- Temporary capacity outcome: per-user pending job limit.
  -- Keep `auto_enrichment_pending = true` so reconciliation retries when capacity frees up.
  SELECT pg_catalog.count(*)::int INTO v_user_pending
  FROM app.background_jobs
  WHERE user_id = v_user_id
    AND job_type = 'resource.enrich'
    AND status IN ('queued', 'running');
  IF v_user_pending >= GREATEST(1, COALESCE(p_user_max_pending, 10)) THEN
    RETURN 'quota_exceeded';
  END IF;

  -- Temporary capacity outcome: global capacity admission under shared advisory lock 910001002.
  -- Keep `auto_enrichment_pending = true` so reconciliation retries when capacity frees up.
  PERFORM pg_catalog.pg_advisory_xact_lock(910001002);
  SELECT pg_catalog.count(*) INTO v_global_pending
  FROM app.background_jobs
  WHERE job_type = 'resource.enrich'
    AND status IN ('queued', 'running');
  IF v_global_pending >= GREATEST(1, COALESCE(p_global_max_pending, 50)) THEN
    RETURN 'queue_full';
  END IF;

  v_new_gen := COALESCE(v_existing_enr_gen, 0) + 1;
  v_new_enr_id := pg_catalog.gen_random_uuid();

  -- Cancel any leftover queued enrichment jobs (including stale earlier-generation jobs) for this resource.
  UPDATE app.background_jobs
  SET status = 'cancelled',
      completed_at = v_now,
      updated_at = v_now
  WHERE user_id = v_user_id
    AND resource_id = p_resource_id
    AND job_type = 'resource.enrich'
    AND status = 'queued';

  INSERT INTO app.background_jobs (
    job_type,
    user_id,
    resource_id,
    status,
    run_at,
    max_attempts,
    idempotency_key,
    payload,
    created_at,
    updated_at
  )
  VALUES (
    'resource.enrich',
    v_user_id,
    p_resource_id,
    'queued',
    v_now,
    GREATEST(1, LEAST(COALESCE(p_max_attempts, 3), 5)),
    v_idem_key,
    pg_catalog.jsonb_build_object(
      'resourceId', p_resource_id::text,
      'generation', v_new_gen,
      'sourceExtractionGeneration', p_extraction_generation,
      'enrichmentId', v_new_enr_id::text
    ),
    v_now,
    v_now
  )
  RETURNING id INTO v_new_job_id;

  -- Atomically replace the row, clearing ALL obsolete AI output, provenance, reviews & timestamps.
  INSERT INTO app.resource_enrichments (
    resource_id, user_id, enrichment_id, enrichment_status,
    generation, source_extraction_generation,
    provider, model, prompt_version, schema_version, is_synthetic,
    suggested_title, summary, purpose, purpose_detail,
    category_suggestions, tag_suggestions, next_actions, deadline_candidates,
    uncertainty_notes, suggestion_reviews, last_error_code,
    active_job_id, requested_at, started_at, completed_at, updated_at
  )
  VALUES (
    p_resource_id, v_user_id, v_new_enr_id, 'queued',
    v_new_gen, p_extraction_generation,
    NULL, NULL, NULL, NULL, false,
    NULL, NULL, NULL, NULL,
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    '[]'::jsonb, '{}'::jsonb, NULL,
    v_new_job_id, v_now, NULL, NULL, v_now
  )
  ON CONFLICT (resource_id) DO UPDATE SET
    enrichment_id = EXCLUDED.enrichment_id,
    enrichment_status = 'queued',
    generation = EXCLUDED.generation,
    source_extraction_generation = EXCLUDED.source_extraction_generation,
    provider = NULL,
    model = NULL,
    prompt_version = NULL,
    schema_version = NULL,
    is_synthetic = false,
    suggested_title = NULL,
    summary = NULL,
    purpose = NULL,
    purpose_detail = NULL,
    category_suggestions = '[]'::jsonb,
    tag_suggestions = '[]'::jsonb,
    next_actions = '[]'::jsonb,
    deadline_candidates = '[]'::jsonb,
    uncertainty_notes = '[]'::jsonb,
    suggestion_reviews = '{}'::jsonb,
    last_error_code = NULL,
    active_job_id = EXCLUDED.active_job_id,
    requested_at = EXCLUDED.requested_at,
    started_at = NULL,
    completed_at = NULL,
    updated_at = v_now;

  -- Terminal success: mark pending cleared & record checked generation.
  UPDATE app.resource_extractions
  SET auto_enrichment_pending = false,
      auto_enrichment_checked_gen = GREATEST(auto_enrichment_checked_gen, p_extraction_generation)
  WHERE user_id = v_user_id AND resource_id = p_resource_id;

  RETURN 'queued';
END;
$$;

REVOKE ALL ON FUNCTION app.schedule_auto_enrichment(uuid, integer, boolean, integer, integer, integer) FROM PUBLIC;

-- 5. Bounded read-only candidate discovery for crash recovery (FIX-S10R2-02).
--    Replaces single-transaction `app.reconcile_auto_enrichments()` so the worker processes
--    each candidate in its OWN independent short transaction — releasing row locks and
--    advisory lock 910001002 before touching any other user/resource.
DROP FUNCTION IF EXISTS app.reconcile_auto_enrichments(boolean, integer, integer, integer, integer);

CREATE OR REPLACE FUNCTION app.list_pending_auto_enrichments(
  p_batch_size integer DEFAULT 10
)
RETURNS TABLE (resource_id uuid, generation integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT e.resource_id, e.generation
  FROM app.resource_extractions e
  WHERE e.auto_enrichment_pending = true
    AND e.extraction_status IN ('extracted', 'limited')
  ORDER BY e.updated_at ASC, e.resource_id ASC
  LIMIT GREATEST(1, LEAST(COALESCE(p_batch_size, 10), 50));
$$;

REVOKE ALL ON FUNCTION app.list_pending_auto_enrichments(integer) FROM PUBLIC;

-- 6. Grants (worker_role gets only narrow EXECUTE + column UPDATE on auto_enrichment_pending).
DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  -- Owner policy allowing SECURITY DEFINER functions to read/write extraction & job state.
  EXECUTE 'DROP POLICY IF EXISTS pol_users_migrator_auto_lock ON app.users';
  EXECUTE format($p$CREATE POLICY pol_users_migrator_auto_lock ON app.users
    FOR SELECT TO %I USING (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_users_migrator_auto_update ON app.users';
  EXECUTE format($p$CREATE POLICY pol_users_migrator_auto_update ON app.users
    FOR UPDATE TO %I USING (true) WITH CHECK (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_resources_migrator_auto_lock ON app.resources';
  EXECUTE format($p$CREATE POLICY pol_resources_migrator_auto_lock ON app.resources
    FOR SELECT TO %I USING (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_resources_migrator_auto_update ON app.resources';
  EXECUTE format($p$CREATE POLICY pol_resources_migrator_auto_update ON app.resources
    FOR UPDATE TO %I USING (true) WITH CHECK (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_migrator_auto ON app.resource_extractions';
  EXECUTE format($p$CREATE POLICY pol_res_ext_migrator_auto ON app.resource_extractions
    FOR ALL TO %I USING (true) WITH CHECK (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_migrator_auto ON app.user_preferences';
  EXECUTE format($p$CREATE POLICY pol_user_prefs_migrator_auto ON app.user_preferences
    FOR SELECT TO %I USING (true)$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_migrator_auto ON app.resource_enrichments';
  EXECUTE format($p$CREATE POLICY pol_res_enr_migrator_auto ON app.resource_enrichments
    FOR ALL TO %I USING (true) WITH CHECK (true)$p$, current_user);
  -- Narrow RLS policy allowing schedule_auto_enrichment() to inspect resource.enrich
  -- idempotency keys AND pass UPDATE -> status='cancelled' WITH CHECK.
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_sel ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_auto_sel ON app.background_jobs
    FOR SELECT TO %I USING (job_type = 'resource.enrich')$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_ins ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_auto_ins ON app.background_jobs
    FOR INSERT TO %I WITH CHECK (job_type = 'resource.enrich' AND status = 'queued')$p$, current_user);
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_upd ON app.background_jobs';
  EXECUTE format($p$CREATE POLICY pol_bg_jobs_migrator_auto_upd ON app.background_jobs
    FOR UPDATE TO %I USING (job_type = 'resource.enrich' AND status = 'queued') WITH CHECK (job_type = 'resource.enrich' AND status = 'cancelled')$p$, current_user);

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget_v2(text, integer, integer, integer, integer, integer, integer) FROM %I', app_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.schedule_auto_enrichment(uuid, integer, boolean, integer, integer, integer) FROM %I', app_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.list_pending_auto_enrichments(integer) FROM %I', app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.reserve_ai_budget_v2(text, integer, integer, integer, integer, integer, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.schedule_auto_enrichment(uuid, integer, boolean, integer, integer, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.list_pending_auto_enrichments(integer) TO %I', worker_role);
    EXECUTE format('GRANT UPDATE (auto_enrichment_pending) ON TABLE app.resource_extractions TO %I', worker_role);
  END IF;
END
$$;

-- Down Migration
-- Reverts Stage 10-R / 10-R2 additions cleanly while preserving Stage 01-10 baseline ('stage-10').
DO $$
DECLARE
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE UPDATE (auto_enrichment_pending) ON TABLE app.resource_extractions FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.list_pending_auto_enrichments(integer) FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.schedule_auto_enrichment(uuid, integer, boolean, integer, integer, integer) FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget_v2(text, integer, integer, integer, integer, integer, integer) FROM %I', worker_role);
  END IF;

  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_upd ON app.background_jobs';
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_ins ON app.background_jobs';
  EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_migrator_auto_sel ON app.background_jobs';
  EXECUTE 'DROP POLICY IF EXISTS pol_res_enr_migrator_auto ON app.resource_enrichments';
  EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_migrator_auto ON app.user_preferences';
  EXECUTE 'DROP POLICY IF EXISTS pol_res_ext_migrator_auto ON app.resource_extractions';
  EXECUTE 'DROP POLICY IF EXISTS pol_resources_migrator_auto_update ON app.resources';
  EXECUTE 'DROP POLICY IF EXISTS pol_resources_migrator_auto_lock ON app.resources';
  EXECUTE 'DROP POLICY IF EXISTS pol_users_migrator_auto_update ON app.users';
  EXECUTE 'DROP POLICY IF EXISTS pol_users_migrator_auto_lock ON app.users';
END
$$;

DROP FUNCTION IF EXISTS app.list_pending_auto_enrichments(integer);
DROP FUNCTION IF EXISTS app.reconcile_auto_enrichments(boolean, integer, integer, integer, integer);
DROP FUNCTION IF EXISTS app.schedule_auto_enrichment(uuid, integer, boolean, integer, integer, integer);
DROP FUNCTION IF EXISTS app.reserve_ai_budget_v2(text, integer, integer, integer, integer, integer, integer);

DELETE FROM app.ai_usage_ledger
WHERE window_kind IN ('global_tokens_minute', 'global_tokens_day');

ALTER TABLE app.ai_usage_ledger
  DROP CONSTRAINT IF EXISTS ai_usage_ledger_window_kind_check;

ALTER TABLE app.ai_usage_ledger
  ADD CONSTRAINT ai_usage_ledger_window_kind_check
  CHECK (window_kind IN ('global_minute', 'global_day', 'user_day'));

ALTER TABLE app.resource_extractions
  DROP COLUMN IF EXISTS auto_enrichment_checked_gen,
  DROP COLUMN IF EXISTS auto_enrichment_pending;
