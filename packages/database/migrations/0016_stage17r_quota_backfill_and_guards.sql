-- Up Migration
-- Stage 17-R forward-only security hardening & quota migration (preserves 0001-0015 byte-for-byte):
-- 1. FIX-S17R-02: Transactionally migrate any legacy raw-user-ID rows (`user:<id>:day:<YYYY-MM-DD>`)
--    in `app.email_delivery_quotas` to the canonical SHA-256 hashed format
--    (`u:<64-hex>:day:<YYYY-MM-DD>`), summing counters on conflict so zero reservations are lost
--    or double-counted, leaving global hourly/daily rows intact, and deleting obsolete raw rows.
-- 2. FIX-S17R-02: Fail closed in `app.reserve_email_delivery` when any quota limit parameter
--    is NULL or <= 0 (returns `quota_limited` / `INVALID_QUOTA_CONFIG`, never admits delivery).
-- 3. FIX-S17R-03: Explicitly re-ensure superseded v1 `app.reserve_ai_budget` remains revoked.
--    Because hashing raw user IDs is an irreversible privacy transformation, automatic rollback
--    of this migration is intentionally blocked in the Down Migration below (forward-recovery only).

-- Prevent concurrent reservations/inserts from racing with legacy-key backfill or resetting counters.
LOCK TABLE app.email_delivery_quotas IN EXCLUSIVE MODE;

DO $$
DECLARE
  v_legacy record;
  v_raw_user_id text;
  v_day_str text;
  v_hashed_key text;
BEGIN
  FOR v_legacy IN
    SELECT bucket_key, window_end, sent_count, updated_at
    FROM app.email_delivery_quotas
    WHERE bucket_key ~ '^user:.+:day:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  LOOP
    v_day_str := pg_catalog.substring(v_legacy.bucket_key, ':day:([0-9]{4}-[0-9]{2}-[0-9]{2})$');
    v_raw_user_id := pg_catalog.substring(
      v_legacy.bucket_key,
      '^user:(.+):day:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    );
    IF v_raw_user_id IS NULL OR v_day_str IS NULL THEN
      CONTINUE;
    END IF;

    v_hashed_key := 'u:' || pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_raw_user_id, 'UTF8')),
      'hex'
    ) || ':day:' || v_day_str;

    INSERT INTO app.email_delivery_quotas (bucket_key, window_end, sent_count, updated_at)
    VALUES (v_hashed_key, v_legacy.window_end, v_legacy.sent_count, v_legacy.updated_at)
    ON CONFLICT (bucket_key) DO UPDATE SET
      sent_count = app.email_delivery_quotas.sent_count + EXCLUDED.sent_count,
      window_end = GREATEST(app.email_delivery_quotas.window_end, EXCLUDED.window_end),
      updated_at = GREATEST(app.email_delivery_quotas.updated_at, EXCLUDED.updated_at);

    DELETE FROM app.email_delivery_quotas WHERE bucket_key = v_legacy.bucket_key;
  END LOOP;
END
$$;

-- Hardened app.reserve_email_delivery: fail closed on NULL or <= 0 quota limits (never GREATEST(1, NULL)).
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

  IF p_global_hourly_limit IS NULL OR p_global_hourly_limit <= 0
     OR p_global_daily_limit IS NULL OR p_global_daily_limit <= 0
     OR p_per_user_daily_limit IS NULL OR p_per_user_daily_limit <= 0 THEN
    RETURN QUERY SELECT 'quota_limited'::text, 'INVALID_QUOTA_CONFIG'::text, NULL::uuid, NULL::text,
      NULL::timestamptz(3), NULL::text, 0, 0, NULL::text, 60000;
    RETURN;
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
  IF v_cnt >= p_global_daily_limit THEN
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
  IF v_cnt >= p_global_hourly_limit THEN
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
  IF v_cnt >= p_per_user_daily_limit THEN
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

-- Re-confirm superseded v1 RPC cannot be invoked by non-owner roles.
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
-- INTENTIONALLY FORWARD-ONLY:
-- Legacy raw-user-ID email quota bucket keys were irreversibly SHA-256 hashed for privacy
-- and cannot be reconstructed without fabricating user identifiers. Additionally, rolling back
-- must never restore superseded insecure RPC access (`app.reserve_ai_budget` v1).
-- Use forward-recovery migrations if further adjustments are needed.
DO $$
BEGIN
  RAISE EXCEPTION 'Migration 0016_stage17r_quota_backfill_and_guards is forward-only: hashed email quota keys cannot be reversed to raw user IDs. Apply a forward-recovery migration instead.';
END
$$;
