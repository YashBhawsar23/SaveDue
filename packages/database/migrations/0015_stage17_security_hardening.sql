-- Up Migration
-- Stage 17 security hardening (additive, reversible; migrations 0001-0014 remain untouched):
-- 1. SEC-S17-001: Hash user_id with SHA-256 in app.email_delivery_quotas.bucket_key (fixed 81 chars <= 128;
--    prevents CHECK overflow for 109-128 char user IDs and avoids retaining raw deleted user IDs).
-- 2. SEC-S17-002: Fail closed when any limit parameter (or token estimate) is NULL in app.reserve_ai_budget_v2.
-- 3. SEC-S17-003: Revoke EXECUTE on superseded app.reserve_ai_budget (v1) from worker roles.
-- 4. SEC-S17-004: Clamp p_retry_delay_ms upper bound (86400000 ms), default NULL p_unsub_ttl_days to 90,
--    and reject malformed non-null p_unsub_token_hash in email delivery RPCs.

-- Note: app.foundation_metadata.stage_version is intentionally NOT altered by this migration.

-- 1. Hardened app.reserve_ai_budget_v2 (NULL-safe limit guards).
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
  tok_cost integer;
BEGIN
  IF p_user_id IS NULL OR pg_catalog.btrim(p_user_id) = '' THEN
    RETURN 'user_daily_limit';
  END IF;
  IF p_global_rpm IS NULL OR p_global_rpm <= 0 THEN RETURN 'global_rpm_limit'; END IF;
  IF p_global_rpd IS NULL OR p_global_rpd <= 0 THEN RETURN 'global_rpd_limit'; END IF;
  IF p_user_rpd IS NULL OR p_user_rpd <= 0 THEN RETURN 'user_daily_limit'; END IF;
  IF p_global_tpm IS NULL OR p_global_tpm <= 0 THEN RETURN 'global_tpm_limit'; END IF;
  IF p_global_tpd IS NULL OR p_global_tpd <= 0 THEN RETURN 'global_tpd_limit'; END IF;
  IF p_estimated_tokens IS NULL OR p_estimated_tokens <= 0 THEN RETURN 'global_tpm_limit'; END IF;

  tok_cost := p_estimated_tokens;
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

-- 2. Hardened app.reserve_email_delivery (SHA-256 hashed user bucket key, COALESCE TTL, strict token hash validation).
CREATE OR REPLACE FUNCTION app.reserve_email_delivery(
  p_job_id uuid,
  p_lease_token uuid,
  p_worker_id text,
  p_delivery_id uuid,
  p_reminder_id uuid,
  p_reminder_version integer,
  p_due_at_epoch_ms bigint,
  p_global_hourly_limit integer,
  p_global_daily_limit integer,
  p_per_user_daily_limit integer,
  p_provider_name text,
  p_unsub_token_hash text,
  p_unsub_ttl_days integer DEFAULT 90
)
RETURNS TABLE (
  outcome text,
  reason_code text,
  fence_token uuid,
  recipient_email text,
  due_at timestamptz(3),
  scheduled_timezone text,
  attempt_count integer,
  max_attempts integer,
  occurrence_key text,
  retry_after_ms integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_job record;
  v_job_recheck record;
  v_user record;
  v_res record;
  v_rem record;
  v_del record;
  v_email_pref boolean;
  v_now timestamptz(3);
  v_expected_due timestamptz(3);
  v_fence uuid;
  v_day_key text;
  v_hour_key text;
  v_user_day_key text;
  v_day_end timestamptz(3);
  v_hour_end timestamptz(3);
  v_cnt integer;
  v_defer_until timestamptz(3);
  v_defer_ms integer;
BEGIN
  IF p_unsub_token_hash IS NOT NULL AND p_unsub_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid unsubscribe token hash format';
  END IF;

  SELECT j.id, j.user_id, j.resource_id, j.payload
  INTO v_job
  FROM app.background_jobs j
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.send_email';

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'lease_lost'::text, 'LEASE_LOST'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  IF v_job.payload->>'channel' IS DISTINCT FROM 'email'
     OR v_job.payload->>'deliveryId' IS DISTINCT FROM p_delivery_id::text
     OR v_job.payload->>'reminderId' IS DISTINCT FROM p_reminder_id::text
     OR v_job.payload->>'reminderVersion' IS DISTINCT FROM p_reminder_version::text
     OR v_job.payload->>'dueAtEpochMs' IS DISTINCT FROM p_due_at_epoch_ms::text THEN
    RETURN QUERY SELECT 'identity_mismatch'::text, 'PAYLOAD_MISMATCH'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  SELECT u.id, u.email, u.email_verified
  INTO v_user
  FROM app.users u
  WHERE u.id = v_job.user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'suppressed'::text, 'OWNER_DELETED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  SELECT res.id, res.status
  INTO v_res
  FROM app.resources res
  WHERE res.user_id = v_job.user_id AND res.id = v_job.resource_id
  FOR UPDATE;

  SELECT r.id, r.status, r.version, r.due_at, r.scheduled_timezone
  INTO v_rem
  FROM app.reminders r
  WHERE r.user_id = v_job.user_id AND r.id = p_reminder_id AND r.resource_id = v_job.resource_id
  FOR UPDATE;

  SELECT COALESCE(p.email_reminders_enabled, false)
  INTO v_email_pref
  FROM app.user_preferences p
  WHERE p.user_id = v_job.user_id
  FOR UPDATE;
  v_email_pref := COALESCE(v_email_pref, false);

  SELECT d.id, d.user_id, d.resource_id, d.reminder_id, d.reminder_version, d.due_at,
         d.channel, d.status, d.occurrence_key, d.attempt_count, d.max_attempts,
         d.next_attempt_at, d.last_error_code, d.active_job_id
  INTO v_del
  FROM app.notification_deliveries d
  WHERE d.id = p_delivery_id
    AND d.user_id = v_job.user_id
    AND d.resource_id = v_job.resource_id
    AND d.channel = 'email'
  FOR UPDATE;

  SELECT j.id, j.user_id, j.resource_id, j.status, j.lease_token, j.lease_owner, j.lease_expires_at
  INTO v_job
  FROM app.background_jobs j
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.send_email'
  FOR UPDATE;

  IF NOT FOUND
     OR v_job.status <> 'running'
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.lease_owner IS DISTINCT FROM p_worker_id
     OR v_job.lease_expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT 'lease_lost'::text, 'LEASE_LOST'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  IF v_del.id IS NULL
     OR v_del.reminder_id IS DISTINCT FROM p_reminder_id
     OR v_del.reminder_version IS DISTINCT FROM p_reminder_version
     OR (round(extract(epoch FROM v_del.due_at) * 1000))::bigint IS DISTINCT FROM p_due_at_epoch_ms
     OR v_del.active_job_id IS DISTINCT FROM p_job_id THEN
    RETURN QUERY SELECT 'identity_mismatch'::text, 'DELIVERY_MISMATCH'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  IF v_del.status = 'accepted' THEN
    RETURN QUERY SELECT 'already_accepted'::text, NULL::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_del.status = 'ambiguous' THEN
    RETURN QUERY SELECT 'ambiguous_halted'::text, 'AMBIGUOUS_OUTCOME_HALTED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_del.status = 'processing' THEN
    v_now := date_trunc('milliseconds', clock_timestamp());
    UPDATE app.notification_deliveries
    SET status = 'ambiguous',
        last_error_code = 'WORKER_CRASH_AFTER_RESERVE',
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'ambiguous_halted'::text, 'WORKER_CRASH_AFTER_RESERVE'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_del.status IN ('suppressed', 'permanent_failure') THEN
    RETURN QUERY SELECT 'suppressed'::text, 'DELIVERY_TERMINAL'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  v_now := date_trunc('milliseconds', clock_timestamp());

  IF v_del.attempt_count >= v_del.max_attempts THEN
    UPDATE app.notification_deliveries
    SET status = 'permanent_failure',
        last_error_code = COALESCE(v_del.last_error_code, 'MAX_ATTEMPTS_EXHAUSTED'),
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'max_attempts_exhausted'::text, 'MAX_ATTEMPTS_EXHAUSTED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_res.id IS NULL OR v_res.status <> 'active' THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed', suppressed_reason = 'RESOURCE_INACTIVE',
        next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'RESOURCE_INACTIVE'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  v_expected_due := date_trunc('milliseconds', to_timestamp(p_due_at_epoch_ms::double precision / 1000.0));

  IF v_rem.id IS NULL OR v_rem.status <> 'scheduled' THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed', suppressed_reason = 'REMINDER_NOT_ACTIVE',
        next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'REMINDER_NOT_ACTIVE'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_rem.version <> p_reminder_version OR date_trunc('milliseconds', v_rem.due_at) <> v_expected_due THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed', suppressed_reason = 'REMINDER_CHANGED',
        next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'REMINDER_CHANGED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_rem.due_at > v_now THEN
    RETURN QUERY SELECT 'not_due'::text, 'NOT_DUE_YET'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_email_pref = false THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed', suppressed_reason = 'PREFERENCE_DISABLED',
        next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'PREFERENCE_DISABLED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_user.email_verified IS DISTINCT FROM true OR btrim(COALESCE(v_user.email, '')) = '' THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed', suppressed_reason = 'EMAIL_UNVERIFIED',
        next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'EMAIL_UNVERIFIED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, NULL::integer;
    RETURN;
  END IF;

  IF v_del.status IN ('pending', 'retryable_failure', 'quota_deferred')
     AND v_del.next_attempt_at IS NOT NULL
     AND v_del.next_attempt_at > v_now THEN
    v_defer_ms := GREATEST(1000, LEAST(86400000, (extract(epoch FROM (v_del.next_attempt_at - v_now)) * 1000)::integer));
    RETURN QUERY SELECT 'retry_not_due'::text,
      CASE WHEN v_del.status = 'quota_deferred' THEN 'QUOTA_DEFERRED_NOT_DUE' ELSE 'RETRY_NOT_DUE_YET' END::text,
      NULL::uuid, NULL::text, NULL::timestamptz(3), NULL::text,
      v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, v_defer_ms;
    RETURN;
  END IF;

  -- Check durable quotas with SHA-256 hashed per-user bucket key (fixed 81 chars <= 128).
  v_day_key := 'global:day:' || pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  v_hour_key := 'global:hour:' || pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24');
  v_user_day_key := 'u:' || pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_job.user_id, 'UTF8')),
    'hex'
  ) || ':day:' || pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  v_day_end := date_trunc('day', v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 day';
  v_hour_end := date_trunc('hour', v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 hour';

  INSERT INTO app.email_delivery_quotas (bucket_key, window_end, sent_count, updated_at)
  VALUES (v_day_key, v_day_end, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;
  SELECT sent_count INTO v_cnt FROM app.email_delivery_quotas WHERE bucket_key = v_day_key FOR UPDATE;
  IF v_cnt >= GREATEST(1, p_global_daily_limit) THEN
    v_defer_until := v_day_end + interval '1 second';
    v_defer_ms := GREATEST(1000, LEAST(86400000, (extract(epoch FROM (v_defer_until - clock_timestamp())) * 1000)::integer));
    UPDATE app.notification_deliveries
    SET status = 'quota_deferred',
        last_error_code = 'GLOBAL_DAILY_QUOTA_EXCEEDED',
        next_attempt_at = v_defer_until,
        updated_at = date_trunc('milliseconds', clock_timestamp())
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'quota_limited'::text, 'GLOBAL_DAILY_QUOTA_EXCEEDED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, v_defer_ms;
    RETURN;
  END IF;

  INSERT INTO app.email_delivery_quotas (bucket_key, window_end, sent_count, updated_at)
  VALUES (v_hour_key, v_hour_end, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;
  SELECT sent_count INTO v_cnt FROM app.email_delivery_quotas WHERE bucket_key = v_hour_key FOR UPDATE;
  IF v_cnt >= GREATEST(1, p_global_hourly_limit) THEN
    v_defer_until := v_hour_end + interval '1 second';
    v_defer_ms := GREATEST(1000, LEAST(3600000, (extract(epoch FROM (v_defer_until - clock_timestamp())) * 1000)::integer));
    UPDATE app.notification_deliveries
    SET status = 'quota_deferred',
        last_error_code = 'GLOBAL_HOURLY_QUOTA_EXCEEDED',
        next_attempt_at = v_defer_until,
        updated_at = date_trunc('milliseconds', clock_timestamp())
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'quota_limited'::text, 'GLOBAL_HOURLY_QUOTA_EXCEEDED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, v_defer_ms;
    RETURN;
  END IF;

  INSERT INTO app.email_delivery_quotas (bucket_key, window_end, sent_count, updated_at)
  VALUES (v_user_day_key, v_day_end, 0, v_now)
  ON CONFLICT (bucket_key) DO NOTHING;
  SELECT sent_count INTO v_cnt FROM app.email_delivery_quotas WHERE bucket_key = v_user_day_key FOR UPDATE;
  IF v_cnt >= GREATEST(1, p_per_user_daily_limit) THEN
    v_defer_until := v_day_end + interval '1 second';
    v_defer_ms := GREATEST(1000, LEAST(86400000, (extract(epoch FROM (v_defer_until - clock_timestamp())) * 1000)::integer));
    UPDATE app.notification_deliveries
    SET status = 'quota_deferred',
        last_error_code = 'USER_DAILY_QUOTA_EXCEEDED',
        next_attempt_at = v_defer_until,
        updated_at = date_trunc('milliseconds', clock_timestamp())
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'quota_limited'::text, 'USER_DAILY_QUOTA_EXCEEDED'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, v_del.attempt_count, v_del.max_attempts, v_del.occurrence_key, v_defer_ms;
    RETURN;
  END IF;

  v_now := date_trunc('milliseconds', clock_timestamp());
  SELECT j.status, j.lease_token, j.lease_owner, j.lease_expires_at
  INTO v_job_recheck
  FROM app.background_jobs j
  WHERE j.id = p_job_id;
  IF NOT FOUND
     OR v_job_recheck.status <> 'running'
     OR v_job_recheck.lease_token IS DISTINCT FROM p_lease_token
     OR v_job_recheck.lease_owner IS DISTINCT FROM p_worker_id
     OR v_job_recheck.lease_expires_at <= v_now THEN
    RETURN QUERY SELECT 'lease_lost'::text, 'LEASE_LOST'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, NULL::integer;
    RETURN;
  END IF;

  UPDATE app.email_delivery_quotas SET sent_count = sent_count + 1, updated_at = v_now WHERE bucket_key = v_day_key;
  UPDATE app.email_delivery_quotas SET sent_count = sent_count + 1, updated_at = v_now WHERE bucket_key = v_hour_key;
  UPDATE app.email_delivery_quotas SET sent_count = sent_count + 1, updated_at = v_now WHERE bucket_key = v_user_day_key;

  IF p_unsub_token_hash IS NOT NULL THEN
    INSERT INTO app.email_unsubscribe_tokens (id, user_id, token_hash, issued_at, expires_at)
    VALUES (
      gen_random_uuid(),
      v_user.id,
      p_unsub_token_hash,
      v_now,
      v_now + make_interval(days => GREATEST(1, LEAST(COALESCE(p_unsub_ttl_days, 90), 365)))
    );
  END IF;

  v_fence := gen_random_uuid();

  UPDATE app.notification_deliveries
  SET status = 'processing',
      attempt_count = v_del.attempt_count + 1,
      last_attempt_at = v_now,
      next_attempt_at = NULL,
      provider_name = left(COALESCE(NULLIF(p_provider_name, ''), 'unknown'), 64),
      processing_fence_token = v_fence,
      active_job_id = p_job_id,
      updated_at = v_now
  WHERE id = v_del.id;

  RETURN QUERY SELECT
    'reserved'::text,
    NULL::text,
    v_fence,
    v_user.email,
    v_rem.due_at,
    v_rem.scheduled_timezone,
    (v_del.attempt_count + 1),
    v_del.max_attempts,
    v_del.occurrence_key,
    NULL::integer;
END
$$;

-- 3. Hardened app.finalize_email_delivery (clamp p_retry_delay_ms upper bound to 86400000 ms).
CREATE OR REPLACE FUNCTION app.finalize_email_delivery(
  p_job_id uuid,
  p_lease_token uuid,
  p_worker_id text,
  p_delivery_id uuid,
  p_fence_token uuid,
  p_outcome text,
  p_error_code text DEFAULT NULL,
  p_provider_reference text DEFAULT NULL,
  p_retry_delay_ms integer DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_del record;
  v_job record;
  v_now timestamptz(3);
  v_updated integer := 0;
  v_safe_outcome text := p_outcome;
  v_safe_err text := CASE WHEN p_error_code IS NULL THEN NULL ELSE left(p_error_code, 64) END;
  v_safe_ref text := CASE WHEN p_provider_reference IS NULL THEN NULL ELSE left(p_provider_reference, 128) END;
BEGIN
  IF v_safe_outcome NOT IN ('accepted', 'retryable_failure', 'permanent_failure', 'ambiguous', 'suppressed') THEN
    RAISE EXCEPTION 'Invalid delivery finalisation outcome';
  END IF;

  SELECT d.id, d.user_id, d.resource_id, d.status, d.attempt_count, d.max_attempts,
         d.active_job_id, d.processing_fence_token
  INTO v_del
  FROM app.notification_deliveries d
  WHERE d.id = p_delivery_id
    AND d.channel = 'email'
  FOR UPDATE;

  IF NOT FOUND
     OR v_del.status <> 'processing'
     OR v_del.active_job_id IS DISTINCT FROM p_job_id
     OR v_del.processing_fence_token IS DISTINCT FROM p_fence_token THEN
    RETURN false;
  END IF;

  SELECT j.id, j.user_id, j.resource_id, j.status, j.lease_token, j.lease_owner, j.lease_expires_at
  INTO v_job
  FROM app.background_jobs j
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.send_email'
  FOR UPDATE;

  v_now := date_trunc('milliseconds', clock_timestamp());

  IF NOT FOUND
     OR v_job.user_id IS DISTINCT FROM v_del.user_id
     OR v_job.resource_id IS DISTINCT FROM v_del.resource_id
     OR v_job.status <> 'running'
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.lease_owner IS DISTINCT FROM p_worker_id
     OR v_job.lease_expires_at <= v_now THEN
    RETURN false;
  END IF;

  IF v_safe_outcome = 'retryable_failure' AND v_del.attempt_count >= v_del.max_attempts THEN
    v_safe_outcome := 'permanent_failure';
    v_safe_err := COALESCE(v_safe_err, 'MAX_ATTEMPTS_EXHAUSTED');
  END IF;

  UPDATE app.notification_deliveries
  SET status = v_safe_outcome,
      accepted_at = CASE WHEN v_safe_outcome = 'accepted' THEN v_now ELSE NULL END,
      next_attempt_at = CASE
        WHEN v_safe_outcome = 'retryable_failure'
          THEN v_now + make_interval(secs => GREATEST(1, LEAST(86400000, COALESCE(p_retry_delay_ms, 5000)))::double precision / 1000.0)
        ELSE NULL
      END,
      suppressed_reason = CASE WHEN v_safe_outcome = 'suppressed' THEN v_safe_err ELSE NULL END,
      last_error_code = CASE WHEN v_safe_outcome = 'accepted' THEN NULL ELSE v_safe_err END,
      provider_reference = CASE WHEN v_safe_outcome = 'accepted' THEN v_safe_ref ELSE NULL END,
      processing_fence_token = NULL,
      updated_at = v_now
  WHERE id = v_del.id
    AND status = 'processing'
    AND active_job_id = p_job_id
    AND processing_fence_token = p_fence_token;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END
$$;

-- 4. Revoke EXECUTE on superseded v1 app.reserve_ai_budget from all non-owner roles.
REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM PUBLIC;
DO $$
DECLARE
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM %I', worker_role);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM %I', app_role);
  END IF;
END
$$;

-- Down Migration
-- Re-grants EXECUTE on v1 app.reserve_ai_budget only to worker_role (matching 0011);
-- retains hardened NULL-safe reserve_ai_budget_v2, hashed quota keys, and bounded retry clamping
-- because reverting those would reintroduce confirmed security/overflow regressions.
DO $$
DECLARE
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) TO %I', worker_role);
  END IF;
END
$$;
