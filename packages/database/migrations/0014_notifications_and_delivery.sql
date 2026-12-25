-- Up Migration
-- Stage 12 / 12-R: In-app notifications, notification preferences, durable per-channel
-- delivery ledger with quota deferral & stranded-job reconciliation, shared email quota
-- buckets, multi-token scoped unsubscribe lifecycle, and canonical-lock SECURITY DEFINER RPCs.
-- Strictly additive & reversible; migrations 0001 through 0013 remain byte-for-byte unchanged.
--
-- Stage 12-R security & concurrency invariants:
-- 1. Existing users stay opted OUT of reminder emails (email_reminders_enabled DEFAULT false).
-- 2. In-app reminder notifications are enabled by default (in_app_reminders_enabled DEFAULT true).
-- 3. Unsubscribe tokens live in app.email_unsubscribe_tokens (SHA-256 hashes only), allowing
--    multiple legitimate emails' links to remain usable simultaneously until expiry or revocation.
-- 4. All worker RPCs use strict canonical lock order:
--      users -> resources -> reminders -> user_preferences -> deliveries -> background_jobs -> quotas
--    (with SKIP LOCKED in discovery to prevent deadlocks with concurrent domain mutations).
-- 5. All delivery RPCs validate exact identity binding across job row, job payload, delivery row,
--    active_job_id, reminder, version, due_at, channel, and processing_fence_token.
-- 6. finalize_email_delivery locks and revalidates job lease expiry AFTER waiting on locks.
-- 7. quota_deferred deliveries do NOT burn queue retry attempts and are reconciled durably once
--    the quota window rolls over (or missing/terminal jobs are detected).
-- 8. All 7+ SECURITY DEFINER functions pin search_path = pg_catalog, app and revoke PUBLIC.

-- 1. Extend app.user_preferences with notification preferences.
ALTER TABLE app.user_preferences
  ADD COLUMN IF NOT EXISTS in_app_reminders_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_reminders_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_unsubscribe_updated_at timestamptz(3);

-- 2. Dedicated multi-token scoped unsubscribe table (SHA-256 hashes only; zero direct role access).
CREATE TABLE IF NOT EXISTS app.email_unsubscribe_tokens (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  expires_at timestamptz(3) NOT NULL,
  consumed_at timestamptz(3),
  revoked_at timestamptz(3),
  CONSTRAINT uq_email_unsub_tokens_hash UNIQUE (token_hash),
  CONSTRAINT fk_email_unsub_tokens_user
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE,
  CONSTRAINT chk_email_unsub_tokens_expiry CHECK (expires_at > issued_at)
);

CREATE INDEX IF NOT EXISTS ix_email_unsub_tokens_user_active
  ON app.email_unsubscribe_tokens (user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_email_unsub_tokens_cleanup
  ON app.email_unsubscribe_tokens (expires_at ASC);

ALTER TABLE app.email_unsubscribe_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.email_unsubscribe_tokens FORCE ROW LEVEL SECURITY;

-- 3. In-app notification inbox.
CREATE TABLE IF NOT EXISTS app.notifications (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  resource_id uuid NOT NULL,
  reminder_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'reminder_due' CHECK (kind IN ('reminder_due')),
  occurrence_key text NOT NULL CHECK (char_length(occurrence_key) BETWEEN 1 AND 128),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 240),
  due_at timestamptz(3) NOT NULL,
  scheduled_timezone text NOT NULL CHECK (char_length(scheduled_timezone) BETWEEN 1 AND 64),
  reminder_version integer NOT NULL CHECK (reminder_version >= 1),
  read_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT uq_notifications_user_occurrence UNIQUE (user_id, occurrence_key),
  CONSTRAINT fk_notifications_user
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE,
  CONSTRAINT fk_notifications_resource_owner
    FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources (user_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_notifications_reminder
    FOREIGN KEY (reminder_id)
    REFERENCES app.reminders (id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ix_notifications_user_created_id
  ON app.notifications (user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS ix_notifications_user_unread_created_id
  ON app.notifications (user_id, created_at DESC, id DESC)
  WHERE read_at IS NULL;

ALTER TABLE app.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.notifications FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_notifications_select ON app.notifications;
DROP POLICY IF EXISTS pol_notifications_update ON app.notifications;
DROP POLICY IF EXISTS pol_notifications_delete ON app.notifications;

CREATE POLICY pol_notifications_select ON app.notifications
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_notifications_update ON app.notifications
  FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_notifications_delete ON app.notifications
  FOR DELETE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

-- 4. Durable per-channel delivery ledger (survives background_jobs retention cleanup).
CREATE TABLE IF NOT EXISTS app.notification_deliveries (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  resource_id uuid NOT NULL,
  reminder_id uuid NOT NULL,
  reminder_version integer NOT NULL CHECK (reminder_version >= 1),
  due_at timestamptz(3) NOT NULL,
  channel text NOT NULL CHECK (channel IN ('in_app', 'email')),
  occurrence_key text NOT NULL CHECK (char_length(occurrence_key) BETWEEN 1 AND 128),
  status text NOT NULL CHECK (
    status IN (
      'pending',
      'quota_deferred',
      'processing',
      'accepted',
      'retryable_failure',
      'permanent_failure',
      'ambiguous',
      'suppressed'
    )
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  requeue_seq integer NOT NULL DEFAULT 0 CHECK (requeue_seq BETWEEN 0 AND 1000),
  next_attempt_at timestamptz(3),
  last_attempt_at timestamptz(3),
  accepted_at timestamptz(3),
  suppressed_reason text CHECK (
    suppressed_reason IS NULL OR char_length(suppressed_reason) <= 64
  ),
  last_error_code text CHECK (
    last_error_code IS NULL OR char_length(last_error_code) <= 64
  ),
  provider_name text CHECK (
    provider_name IS NULL OR char_length(provider_name) <= 64
  ),
  provider_reference text CHECK (
    provider_reference IS NULL OR char_length(provider_reference) <= 128
  ),
  active_job_id uuid,
  processing_fence_token uuid,
  created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT uq_notif_deliveries_user_occurrence UNIQUE (user_id, occurrence_key),
  CONSTRAINT fk_notif_deliveries_user
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE,
  CONSTRAINT fk_notif_deliveries_resource_owner
    FOREIGN KEY (user_id, resource_id)
    REFERENCES app.resources (user_id, id)
    ON DELETE CASCADE,
  CONSTRAINT fk_notif_deliveries_reminder
    FOREIGN KEY (reminder_id)
    REFERENCES app.reminders (id)
    ON DELETE CASCADE,
  CONSTRAINT chk_notif_deliveries_accepted_ts CHECK (
    (status = 'accepted' AND accepted_at IS NOT NULL)
    OR (status <> 'accepted' AND accepted_at IS NULL)
  ),
  CONSTRAINT chk_notif_deliveries_fence CHECK (
    (status = 'processing' AND processing_fence_token IS NOT NULL)
    OR (status <> 'processing' AND processing_fence_token IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS ix_notif_deliveries_retry
  ON app.notification_deliveries (next_attempt_at ASC, id ASC)
  WHERE status IN ('pending', 'quota_deferred', 'retryable_failure');

CREATE INDEX IF NOT EXISTS ix_notif_deliveries_reconcile
  ON app.notification_deliveries (status, updated_at ASC, id ASC)
  WHERE status IN ('pending', 'quota_deferred', 'retryable_failure', 'processing');

CREATE INDEX IF NOT EXISTS ix_notif_deliveries_reminder_lookup
  ON app.notification_deliveries (reminder_id, due_at, channel);

ALTER TABLE app.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.notification_deliveries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_notif_deliveries_select ON app.notification_deliveries;

CREATE POLICY pol_notif_deliveries_select ON app.notification_deliveries
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

-- 5. Shared durable email quota buckets (multi-worker safe; zero direct role access).
CREATE TABLE IF NOT EXISTS app.email_delivery_quotas (
  bucket_key text PRIMARY KEY CHECK (char_length(bucket_key) BETWEEN 1 AND 128),
  window_end timestamptz(3) NOT NULL,
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now())
);

CREATE INDEX IF NOT EXISTS ix_email_delivery_quotas_window_end
  ON app.email_delivery_quotas (window_end ASC);

ALTER TABLE app.email_delivery_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.email_delivery_quotas FORCE ROW LEVEL SECURITY;

-- 6. Narrow SECURITY DEFINER RPCs (pinned search_path, PUBLIC revoked, canonical lock order).

-- 6a. Two-phase canonical-lock due-reminder discovery + stranded delivery reconciliation.
-- Phase 1 reads candidates WITHOUT locks; Phase 2 sorts globally by (user_id, resource_id, reminder_id)
-- and acquires SKIP LOCKED in canonical order (users -> resources -> reminders -> delivery -> jobs)
-- so circular deadlocks against domain mutations are impossible.
CREATE OR REPLACE FUNCTION app.discover_due_reminders(
  p_batch_size integer DEFAULT 50,
  p_email_enabled boolean DEFAULT false,
  p_in_app_max_attempts integer DEFAULT 5,
  p_email_max_attempts integer DEFAULT 5
)
RETURNS TABLE (
  discovered_in_app integer,
  discovered_email integer,
  reopened_suppressed integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 50), 200));
  v_in_app_max integer := GREATEST(1, LEAST(COALESCE(p_in_app_max_attempts, 5), 20));
  v_email_max integer := GREATEST(1, LEAST(COALESCE(p_email_max_attempts, 5), 20));
  v_now timestamptz(3) := date_trunc('milliseconds', clock_timestamp());
  v_in_app_count integer := 0;
  v_email_count integer := 0;
  v_reopened_count integer := 0;
  v_cand record;
  v_locked_uid text;
  v_res_status text;
  v_rem record;
  v_in_app_pref boolean;
  v_email_pref boolean;
  v_email_verified boolean;
  v_occ_key text;
  v_job_key text;
  v_due_epoch_ms bigint;
  v_delivery_id uuid;
  v_job_id uuid;
  v_existing record;
  v_has_job boolean := false;
  v_job_status text;
  v_job_lease_expires timestamptz(3);
  v_existing_job_id uuid;
  v_payload jsonb;
BEGIN
  -- Part A: Reconcile stranded non-terminal deliveries (abandoned processing, missing/terminal jobs,
  -- or due quota_deferred rows) in canonical lock order using bounded non-blocking SKIP LOCKED.
  FOR v_cand IN
    SELECT d.id AS delivery_id, d.user_id, d.resource_id, d.reminder_id, d.channel
    FROM app.notification_deliveries d
    LEFT JOIN app.background_jobs j ON j.id = d.active_job_id
    WHERE (
      (
        d.status = 'processing'
        AND (
          j.id IS NULL
          OR j.status IN ('succeeded', 'dead_letter', 'cancelled')
          OR (j.status = 'running' AND j.lease_expires_at <= v_now)
        )
      )
      OR (
        (d.channel = 'in_app' OR p_email_enabled = true)
        AND d.status = 'quota_deferred'
        AND COALESCE(d.next_attempt_at, v_now) <= v_now
        AND (j.id IS NULL OR j.status IN ('succeeded', 'dead_letter', 'cancelled'))
      )
      OR (
        (d.channel = 'in_app' OR p_email_enabled = true)
        AND d.status IN ('pending', 'retryable_failure')
        AND COALESCE(d.next_attempt_at, v_now) <= v_now
        AND (j.id IS NULL OR j.status IN ('succeeded', 'dead_letter', 'cancelled'))
      )
    )
    ORDER BY d.user_id ASC, d.resource_id ASC, d.reminder_id ASC, d.id ASC
    LIMIT v_limit
  LOOP
    -- Canonical lock order with SKIP LOCKED: users -> resources -> reminders -> delivery -> job.
    SELECT u.id, u.email_verified INTO v_locked_uid, v_email_verified
    FROM app.users u WHERE u.id = v_cand.user_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT res.status INTO v_res_status
    FROM app.resources res
    WHERE res.user_id = v_cand.user_id AND res.id = v_cand.resource_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT r.id, r.status, r.version, r.due_at INTO v_rem
    FROM app.reminders r
    WHERE r.user_id = v_cand.user_id AND r.resource_id = v_cand.resource_id AND r.id = v_cand.reminder_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT d.* INTO v_existing
    FROM app.notification_deliveries d
    WHERE d.id = v_cand.delivery_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    v_now := date_trunc('milliseconds', clock_timestamp());

    -- Lock active job row if present.
    v_has_job := false;
    v_job_status := NULL;
    v_job_lease_expires := NULL;
    IF v_existing.active_job_id IS NOT NULL THEN
      SELECT j.status, j.lease_expires_at INTO v_job_status, v_job_lease_expires
      FROM app.background_jobs j
      WHERE j.id = v_existing.active_job_id
      FOR UPDATE;
      IF FOUND THEN
        v_has_job := true;
      END IF;
    END IF;

    -- Case 1: Processing reservation abandoned after possible outbound submission -> ambiguous (NEVER retry!).
    IF v_existing.status = 'processing' THEN
      IF NOT v_has_job
         OR v_job_status IN ('succeeded', 'dead_letter', 'cancelled')
         OR (v_job_status = 'running' AND v_job_lease_expires <= v_now) THEN
        UPDATE app.notification_deliveries
        SET status = 'ambiguous',
            last_error_code = 'WORKER_CRASH_AFTER_RESERVE',
            next_attempt_at = NULL,
            processing_fence_token = NULL,
            updated_at = v_now
        WHERE id = v_existing.id;
      END IF;
      CONTINUE;
    END IF;

    -- Case 2: Only reconcile pending / retryable_failure / due quota_deferred when job missing or terminal.
    IF v_existing.status NOT IN ('pending', 'retryable_failure', 'quota_deferred') THEN
      CONTINUE;
    END IF;
    IF v_has_job AND v_job_status IN ('queued', 'running') THEN
      CONTINUE;
    END IF;
    IF v_existing.next_attempt_at IS NOT NULL AND v_existing.next_attempt_at > v_now THEN
      CONTINUE;
    END IF;

    -- Suppress if resource inactive or reminder changed/cancelled/completed.
    v_due_epoch_ms := (round(extract(epoch FROM v_existing.due_at) * 1000))::bigint;
    IF v_res_status <> 'active' OR v_rem.status <> 'scheduled'
       OR v_rem.version <> v_existing.reminder_version
       OR date_trunc('milliseconds', v_rem.due_at) <> date_trunc('milliseconds', v_existing.due_at) THEN
      UPDATE app.notification_deliveries
      SET status = 'suppressed',
          suppressed_reason = CASE
            WHEN v_res_status <> 'active' THEN 'RESOURCE_INACTIVE'
            WHEN v_rem.status <> 'scheduled' THEN 'REMINDER_NOT_ACTIVE'
            ELSE 'REMINDER_CHANGED'
          END,
          next_attempt_at = NULL,
          processing_fence_token = NULL,
          updated_at = v_now
      WHERE id = v_existing.id;
      CONTINUE;
    END IF;

    -- Check current preference & email verification after locks.
    SELECT COALESCE(p.in_app_reminders_enabled, true), COALESCE(p.email_reminders_enabled, false)
    INTO v_in_app_pref, v_email_pref
    FROM app.user_preferences p
    WHERE p.user_id = v_cand.user_id;
    v_in_app_pref := COALESCE(v_in_app_pref, true);
    v_email_pref := COALESCE(v_email_pref, false);

    IF v_existing.channel = 'in_app' AND v_in_app_pref = false THEN
      UPDATE app.notification_deliveries
      SET status = 'suppressed', suppressed_reason = 'PREFERENCE_DISABLED',
          next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
      WHERE id = v_existing.id;
      CONTINUE;
    END IF;

    IF v_existing.channel = 'email' THEN
      IF v_email_pref = false THEN
        UPDATE app.notification_deliveries
        SET status = 'suppressed', suppressed_reason = 'PREFERENCE_DISABLED',
            next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
        WHERE id = v_existing.id;
        CONTINUE;
      END IF;
      IF v_email_verified IS DISTINCT FROM true THEN
        UPDATE app.notification_deliveries
        SET status = 'suppressed', suppressed_reason = 'EMAIL_UNVERIFIED',
            next_attempt_at = NULL, processing_fence_token = NULL, updated_at = v_now
        WHERE id = v_existing.id;
        CONTINUE;
      END IF;
      -- Leave pending/quota_deferred/retryable_failure intact while email transport is disabled.
      IF p_email_enabled = false THEN
        CONTINUE;
      END IF;
    END IF;

    -- Check durable delivery attempt cap (quota deferrals never increment attempt_count!).
    IF v_existing.attempt_count >= v_existing.max_attempts THEN
      UPDATE app.notification_deliveries
      SET status = 'permanent_failure',
          last_error_code = COALESCE(last_error_code, 'MAX_ATTEMPTS_EXHAUSTED'),
          next_attempt_at = NULL,
          processing_fence_token = NULL,
          updated_at = v_now
      WHERE id = v_existing.id;
      CONTINUE;
    END IF;

    IF v_existing.requeue_seq >= 1000 THEN
      UPDATE app.notification_deliveries
      SET status = 'permanent_failure',
          last_error_code = 'REQUEUE_LIMIT_EXCEEDED',
          next_attempt_at = NULL,
          processing_fence_token = NULL,
          updated_at = v_now
      WHERE id = v_existing.id;
      CONTINUE;
    END IF;

    -- Enqueue a replacement fenced job using unique requeue_seq idempotency key.
    v_job_id := gen_random_uuid();
    v_job_key := 'reminder:' || v_existing.reminder_id::text || ':' || v_due_epoch_ms::text ||
                 ':r' || (v_existing.requeue_seq + 1)::text || ':' || v_existing.channel;
    v_payload := jsonb_build_object(
      'reminderId', v_existing.reminder_id::text,
      'reminderVersion', v_existing.reminder_version,
      'dueAtEpochMs', v_due_epoch_ms,
      'channel', v_existing.channel,
      'deliveryId', v_existing.id::text
    );

    INSERT INTO app.background_jobs (
      id, user_id, resource_id, job_type, idempotency_key, payload,
      status, attempt_count, max_attempts, run_at, request_schedule_kind,
      created_at, updated_at
    )
    VALUES (
      v_job_id,
      v_existing.user_id,
      v_existing.resource_id,
      CASE WHEN v_existing.channel = 'email' THEN 'reminder.send_email' ELSE 'reminder.notify_in_app' END,
      v_job_key,
      v_payload,
      'queued',
      0,
      CASE WHEN v_existing.channel = 'email' THEN v_email_max ELSE v_in_app_max END,
      v_now,
      'immediate',
      v_now,
      v_now
    )
    ON CONFLICT (user_id, idempotency_key) DO NOTHING;

    IF NOT FOUND THEN
      SELECT j.id INTO v_existing_job_id
      FROM app.background_jobs j
      WHERE j.user_id = v_existing.user_id AND j.idempotency_key = v_job_key;
      IF FOUND THEN
        v_job_id := v_existing_job_id;
      END IF;
    END IF;

    UPDATE app.notification_deliveries
    SET status = CASE WHEN status = 'quota_deferred' THEN 'pending' ELSE status END,
        requeue_seq = requeue_seq + 1,
        active_job_id = v_job_id,
        next_attempt_at = v_now,
        updated_at = v_now
    WHERE id = v_existing.id;

    IF v_existing.channel = 'email' THEN
      v_email_count := v_email_count + 1;
    ELSE
      v_in_app_count := v_in_app_count + 1;
    END IF;
  END LOOP;

  -- Part B: Discover brand-new due reminders (and suppressed occurrences revisited at newer version).
  -- Phase 1: Non-locking candidate read ordered by due_at ASC, then sorted canonically by (user_id, resource_id, reminder_id).
  FOR v_cand IN
    SELECT s.reminder_id, s.user_id, s.resource_id, s.due_at, s.reminder_version
    FROM (
      SELECT
        r.id AS reminder_id,
        r.user_id,
        r.resource_id,
        r.due_at,
        r.version AS reminder_version
      FROM app.reminders r
      JOIN app.resources res
        ON res.user_id = r.user_id AND res.id = r.resource_id AND res.status = 'active'
      JOIN app.users u
        ON u.id = r.user_id
      LEFT JOIN app.user_preferences p
        ON p.user_id = r.user_id
      WHERE r.status = 'scheduled'
        AND r.due_at <= v_now
        AND (
          (
            COALESCE(p.in_app_reminders_enabled, true) = true
            AND NOT EXISTS (
              SELECT 1
              FROM app.notification_deliveries d
              WHERE d.user_id = r.user_id
                AND d.occurrence_key = (
                  'reminder:' || r.id::text || ':' ||
                  (round(extract(epoch FROM r.due_at) * 1000))::bigint::text || ':in_app'
                )
                AND (d.status <> 'suppressed' OR d.reminder_version >= r.version)
            )
          )
          OR (
            p_email_enabled = true
            AND COALESCE(p.email_reminders_enabled, false) = true
            AND u.email_verified = true
            AND NOT EXISTS (
              SELECT 1
              FROM app.notification_deliveries d
              WHERE d.user_id = r.user_id
                AND d.occurrence_key = (
                  'reminder:' || r.id::text || ':' ||
                  (round(extract(epoch FROM r.due_at) * 1000))::bigint::text || ':email'
                )
                AND (d.status <> 'suppressed' OR d.reminder_version >= r.version)
            )
          )
        )
      ORDER BY r.due_at ASC, r.id ASC
      LIMIT v_limit
    ) s
    ORDER BY s.user_id ASC, s.resource_id ASC, s.reminder_id ASC
  LOOP
    -- Phase 2: Canonical lock acquisition with SKIP LOCKED (no 40P01 suppression!).
    SELECT u.id, u.email_verified INTO v_locked_uid, v_email_verified
    FROM app.users u WHERE u.id = v_cand.user_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;

    SELECT res.status INTO v_res_status
    FROM app.resources res
    WHERE res.user_id = v_cand.user_id AND res.id = v_cand.resource_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND OR v_res_status <> 'active' THEN CONTINUE; END IF;

    SELECT r.id, r.status, r.version, r.due_at INTO v_rem
    FROM app.reminders r
    WHERE r.user_id = v_cand.user_id AND r.resource_id = v_cand.resource_id AND r.id = v_cand.reminder_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND OR v_rem.status <> 'scheduled' THEN CONTINUE; END IF;

    -- Authoritative post-lock clock & eligibility recheck.
    v_now := date_trunc('milliseconds', clock_timestamp());
    IF v_rem.due_at > v_now THEN CONTINUE; END IF;

    SELECT COALESCE(p.in_app_reminders_enabled, true), COALESCE(p.email_reminders_enabled, false)
    INTO v_in_app_pref, v_email_pref
    FROM app.user_preferences p
    WHERE p.user_id = v_cand.user_id;
    v_in_app_pref := COALESCE(v_in_app_pref, true);
    v_email_pref := COALESCE(v_email_pref, false);

    v_due_epoch_ms := (round(extract(epoch FROM v_rem.due_at) * 1000))::bigint;

    -- In-app channel
    IF v_in_app_pref = true THEN
      v_occ_key := 'reminder:' || v_rem.id::text || ':' || v_due_epoch_ms::text || ':in_app';
      SELECT d.id, d.status, d.reminder_version, d.requeue_seq
      INTO v_existing
      FROM app.notification_deliveries d
      WHERE d.user_id = v_cand.user_id AND d.occurrence_key = v_occ_key
      FOR UPDATE;

      IF NOT FOUND THEN
        v_delivery_id := gen_random_uuid();
        v_job_id := gen_random_uuid();
        v_payload := jsonb_build_object(
          'reminderId', v_rem.id::text,
          'reminderVersion', v_rem.version,
          'dueAtEpochMs', v_due_epoch_ms,
          'channel', 'in_app',
          'deliveryId', v_delivery_id::text
        );
        INSERT INTO app.notification_deliveries (
          id, user_id, resource_id, reminder_id, reminder_version, due_at,
          channel, occurrence_key, status, attempt_count, max_attempts, requeue_seq,
          next_attempt_at, active_job_id, created_at, updated_at
        )
        VALUES (
          v_delivery_id, v_cand.user_id, v_cand.resource_id, v_rem.id,
          v_rem.version, v_rem.due_at, 'in_app', v_occ_key,
          'pending', 0, v_in_app_max, 0, v_now, v_job_id, v_now, v_now
        )
        ON CONFLICT (user_id, occurrence_key) DO NOTHING;

        IF FOUND THEN
          INSERT INTO app.background_jobs (
            id, user_id, resource_id, job_type, idempotency_key, payload,
            status, attempt_count, max_attempts, run_at, request_schedule_kind,
            created_at, updated_at
          )
          VALUES (
            v_job_id, v_cand.user_id, v_cand.resource_id, 'reminder.notify_in_app',
            v_occ_key, v_payload, 'queued', 0, v_in_app_max, v_now, 'immediate',
            v_now, v_now
          )
          ON CONFLICT (user_id, idempotency_key) DO NOTHING;
          v_in_app_count := v_in_app_count + 1;
        END IF;
      ELSIF v_existing.status = 'suppressed' AND v_existing.reminder_version < v_rem.version THEN
        v_job_id := gen_random_uuid();
        v_job_key := 'reminder:' || v_rem.id::text || ':' || v_due_epoch_ms::text ||
                     ':v' || v_rem.version::text || ':r' || (v_existing.requeue_seq + 1)::text || ':in_app';
        v_payload := jsonb_build_object(
          'reminderId', v_rem.id::text,
          'reminderVersion', v_rem.version,
          'dueAtEpochMs', v_due_epoch_ms,
          'channel', 'in_app',
          'deliveryId', v_existing.id::text
        );
        UPDATE app.notification_deliveries
        SET reminder_version = v_rem.version,
            status = 'pending',
            attempt_count = 0,
            max_attempts = v_in_app_max,
            requeue_seq = requeue_seq + 1,
            next_attempt_at = v_now,
            suppressed_reason = NULL,
            last_error_code = NULL,
            active_job_id = v_job_id,
            updated_at = v_now
        WHERE id = v_existing.id;

        INSERT INTO app.background_jobs (
          id, user_id, resource_id, job_type, idempotency_key, payload,
          status, attempt_count, max_attempts, run_at, request_schedule_kind,
          created_at, updated_at
        )
        VALUES (
          v_job_id, v_cand.user_id, v_cand.resource_id, 'reminder.notify_in_app',
          v_job_key, v_payload, 'queued', 0, v_in_app_max, v_now, 'immediate',
          v_now, v_now
        )
        ON CONFLICT (user_id, idempotency_key) DO NOTHING;
        v_reopened_count := v_reopened_count + 1;
        v_in_app_count := v_in_app_count + 1;
      END IF;
    END IF;

    -- Email channel (only when server email transport enabled, user opted in, and email verified).
    IF p_email_enabled = true AND v_email_pref = true AND v_email_verified = true THEN
      v_occ_key := 'reminder:' || v_rem.id::text || ':' || v_due_epoch_ms::text || ':email';
      SELECT d.id, d.status, d.reminder_version, d.requeue_seq
      INTO v_existing
      FROM app.notification_deliveries d
      WHERE d.user_id = v_cand.user_id AND d.occurrence_key = v_occ_key
      FOR UPDATE;

      IF NOT FOUND THEN
        v_delivery_id := gen_random_uuid();
        v_job_id := gen_random_uuid();
        v_payload := jsonb_build_object(
          'reminderId', v_rem.id::text,
          'reminderVersion', v_rem.version,
          'dueAtEpochMs', v_due_epoch_ms,
          'channel', 'email',
          'deliveryId', v_delivery_id::text
        );
        INSERT INTO app.notification_deliveries (
          id, user_id, resource_id, reminder_id, reminder_version, due_at,
          channel, occurrence_key, status, attempt_count, max_attempts, requeue_seq,
          next_attempt_at, active_job_id, created_at, updated_at
        )
        VALUES (
          v_delivery_id, v_cand.user_id, v_cand.resource_id, v_rem.id,
          v_rem.version, v_rem.due_at, 'email', v_occ_key,
          'pending', 0, v_email_max, 0, v_now, v_job_id, v_now, v_now
        )
        ON CONFLICT (user_id, occurrence_key) DO NOTHING;

        IF FOUND THEN
          INSERT INTO app.background_jobs (
            id, user_id, resource_id, job_type, idempotency_key, payload,
            status, attempt_count, max_attempts, run_at, request_schedule_kind,
            created_at, updated_at
          )
          VALUES (
            v_job_id, v_cand.user_id, v_cand.resource_id, 'reminder.send_email',
            v_occ_key, v_payload, 'queued', 0, v_email_max, v_now, 'immediate',
            v_now, v_now
          )
          ON CONFLICT (user_id, idempotency_key) DO NOTHING;
          v_email_count := v_email_count + 1;
        END IF;
      ELSIF v_existing.status = 'suppressed' AND v_existing.reminder_version < v_rem.version THEN
        v_job_id := gen_random_uuid();
        v_job_key := 'reminder:' || v_rem.id::text || ':' || v_due_epoch_ms::text ||
                     ':v' || v_rem.version::text || ':r' || (v_existing.requeue_seq + 1)::text || ':email';
        v_payload := jsonb_build_object(
          'reminderId', v_rem.id::text,
          'reminderVersion', v_rem.version,
          'dueAtEpochMs', v_due_epoch_ms,
          'channel', 'email',
          'deliveryId', v_existing.id::text
        );
        UPDATE app.notification_deliveries
        SET reminder_version = v_rem.version,
            status = 'pending',
            attempt_count = 0,
            max_attempts = v_email_max,
            requeue_seq = requeue_seq + 1,
            next_attempt_at = v_now,
            suppressed_reason = NULL,
            last_error_code = NULL,
            active_job_id = v_job_id,
            updated_at = v_now
        WHERE id = v_existing.id;

        INSERT INTO app.background_jobs (
          id, user_id, resource_id, job_type, idempotency_key, payload,
          status, attempt_count, max_attempts, run_at, request_schedule_kind,
          created_at, updated_at
        )
        VALUES (
          v_job_id, v_cand.user_id, v_cand.resource_id, 'reminder.send_email',
          v_job_key, v_payload, 'queued', 0, v_email_max, v_now, 'immediate',
          v_now, v_now
        )
        ON CONFLICT (user_id, idempotency_key) DO NOTHING;
        v_reopened_count := v_reopened_count + 1;
        v_email_count := v_email_count + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN QUERY SELECT v_in_app_count, v_email_count, v_reopened_count;
END
$$;

-- 6b. Complete identity-bound, canonical-locked, lease-fenced in-app notification delivery.
CREATE OR REPLACE FUNCTION app.deliver_in_app_notification(
  p_job_id uuid,
  p_lease_token uuid,
  p_worker_id text,
  p_delivery_id uuid,
  p_reminder_id uuid,
  p_reminder_version integer,
  p_due_at_epoch_ms bigint
)
RETURNS TABLE (
  outcome text,
  reason_code text,
  notification_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_job record;
  v_del record;
  v_rem record;
  v_res record;
  v_in_app_pref boolean;
  v_now timestamptz(3);
  v_notif_id uuid;
  v_title text;
  v_expected_due timestamptz(3);
BEGIN
  -- 1. Non-locking lookup to establish canonical lock order & validate job payload identity.
  SELECT j.id, j.user_id, j.resource_id, j.payload
  INTO v_job
  FROM app.background_jobs j
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.notify_in_app';

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'lease_lost'::text, 'LEASE_LOST'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_job.payload->>'channel' IS DISTINCT FROM 'in_app'
     OR v_job.payload->>'deliveryId' IS DISTINCT FROM p_delivery_id::text
     OR v_job.payload->>'reminderId' IS DISTINCT FROM p_reminder_id::text
     OR v_job.payload->>'reminderVersion' IS DISTINCT FROM p_reminder_version::text
     OR v_job.payload->>'dueAtEpochMs' IS DISTINCT FROM p_due_at_epoch_ms::text THEN
    RETURN QUERY SELECT 'identity_mismatch'::text, 'PAYLOAD_MISMATCH'::text, NULL::uuid;
    RETURN;
  END IF;

  -- 2. Canonical lock order: users -> resources -> reminders -> delivery -> background_jobs.
  PERFORM 1 FROM app.users u WHERE u.id = v_job.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'suppressed'::text, 'OWNER_DELETED'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT res.id, res.status, res.user_title
  INTO v_res
  FROM app.resources res
  WHERE res.user_id = v_job.user_id AND res.id = v_job.resource_id
  FOR UPDATE;

  SELECT r.id, r.status, r.version, r.due_at, r.scheduled_timezone
  INTO v_rem
  FROM app.reminders r
  WHERE r.user_id = v_job.user_id AND r.id = p_reminder_id AND r.resource_id = v_job.resource_id
  FOR UPDATE;

  SELECT d.id, d.user_id, d.resource_id, d.reminder_id, d.reminder_version, d.due_at,
         d.channel, d.status, d.occurrence_key, d.attempt_count, d.active_job_id
  INTO v_del
  FROM app.notification_deliveries d
  WHERE d.id = p_delivery_id
    AND d.user_id = v_job.user_id
    AND d.resource_id = v_job.resource_id
    AND d.channel = 'in_app'
  FOR UPDATE;

  -- 3. Lock and verify active background_jobs lease fence after domain locks.
  SELECT j.id, j.user_id, j.resource_id, j.status, j.lease_token, j.lease_owner, j.lease_expires_at, j.payload
  INTO v_job
  FROM app.background_jobs j
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.notify_in_app'
  FOR UPDATE;

  IF NOT FOUND
     OR v_job.status <> 'running'
     OR v_job.lease_token IS DISTINCT FROM p_lease_token
     OR v_job.lease_owner IS DISTINCT FROM p_worker_id
     OR v_job.lease_expires_at <= clock_timestamp() THEN
    RETURN QUERY SELECT 'lease_lost'::text, 'LEASE_LOST'::text, NULL::uuid;
    RETURN;
  END IF;

  -- 4. Exact identity binding against locked delivery row (prevents cross-reminder mutation!).
  IF v_del.id IS NULL
     OR v_del.reminder_id IS DISTINCT FROM p_reminder_id
     OR v_del.reminder_version IS DISTINCT FROM p_reminder_version
     OR (round(extract(epoch FROM v_del.due_at) * 1000))::bigint IS DISTINCT FROM p_due_at_epoch_ms
     OR v_del.active_job_id IS DISTINCT FROM p_job_id THEN
    RETURN QUERY SELECT 'identity_mismatch'::text, 'DELIVERY_MISMATCH'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_del.status = 'accepted' THEN
    RETURN QUERY SELECT 'already_accepted'::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_del.status IN ('suppressed', 'permanent_failure') THEN
    RETURN QUERY SELECT 'suppressed'::text, COALESCE(v_del.status, 'TERMINAL')::text, NULL::uuid;
    RETURN;
  END IF;

  v_now := date_trunc('milliseconds', clock_timestamp());

  IF v_res.id IS NULL OR v_res.status <> 'active' THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed',
        suppressed_reason = 'RESOURCE_INACTIVE',
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'RESOURCE_INACTIVE'::text, NULL::uuid;
    RETURN;
  END IF;

  v_expected_due := date_trunc('milliseconds', to_timestamp(p_due_at_epoch_ms::double precision / 1000.0));

  IF v_rem.id IS NULL OR v_rem.status <> 'scheduled' THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed',
        suppressed_reason = 'REMINDER_NOT_ACTIVE',
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'REMINDER_NOT_ACTIVE'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_rem.version <> p_reminder_version OR date_trunc('milliseconds', v_rem.due_at) <> v_expected_due THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed',
        suppressed_reason = 'REMINDER_CHANGED',
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'REMINDER_CHANGED'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_rem.due_at > v_now THEN
    RETURN QUERY SELECT 'not_due'::text, 'NOT_DUE_YET'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT COALESCE(p.in_app_reminders_enabled, true)
  INTO v_in_app_pref
  FROM app.user_preferences p
  WHERE p.user_id = v_job.user_id;
  v_in_app_pref := COALESCE(v_in_app_pref, true);

  IF v_in_app_pref = false THEN
    UPDATE app.notification_deliveries
    SET status = 'suppressed',
        suppressed_reason = 'PREFERENCE_DISABLED',
        next_attempt_at = NULL,
        processing_fence_token = NULL,
        updated_at = v_now
    WHERE id = v_del.id;
    RETURN QUERY SELECT 'suppressed'::text, 'PREFERENCE_DISABLED'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Title snapshot stored ONLY for authenticated in-app display (never sent in external emails).
  v_title := left(COALESCE(NULLIF(btrim(v_res.user_title), ''), 'Saved link'), 240);

  v_notif_id := gen_random_uuid();
  INSERT INTO app.notifications (
    id, user_id, resource_id, reminder_id, kind, occurrence_key,
    title, due_at, scheduled_timezone, reminder_version, created_at
  )
  VALUES (
    v_notif_id, v_job.user_id, v_job.resource_id, v_rem.id, 'reminder_due',
    v_del.occurrence_key, v_title, v_rem.due_at, v_rem.scheduled_timezone,
    v_rem.version, v_now
  )
  ON CONFLICT (user_id, occurrence_key) DO NOTHING;

  UPDATE app.notification_deliveries
  SET status = 'accepted',
      attempt_count = v_del.attempt_count + 1,
      last_attempt_at = v_now,
      accepted_at = v_now,
      next_attempt_at = NULL,
      provider_name = 'in_app',
      last_error_code = NULL,
      suppressed_reason = NULL,
      processing_fence_token = NULL,
      updated_at = v_now
  WHERE id = v_del.id;

  RETURN QUERY SELECT 'accepted'::text, NULL::text, v_notif_id;
END
$$;

-- 6c. Complete identity-bound, canonical-locked, quota-deferral-aware email delivery admission.
-- Commits BEFORE any outbound HTTP request so locks are never held during network I/O.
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
  -- 1. Non-locking lookup & authoritative job payload binding check.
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

  -- 2. Canonical lock order: users -> resources -> reminders -> user_preferences -> delivery -> background_jobs.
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

  -- 3. Lock and verify active background_jobs lease fence after domain locks.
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

  -- 4. Exact identity binding against locked delivery row.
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

  -- Enforce durable cumulative delivery attempt cap BEFORE suppression, quota checks, token creation, or outbound send.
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

  -- Enforce durable retry / quota deferral schedule BEFORE quota checks, token creation, or outbound send.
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

  -- Check durable quotas (global day -> global hour -> user day). Defer WITHOUT consuming attempt_count!
  v_day_key := 'global:day:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  v_hour_key := 'global:hour:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24');
  v_user_day_key := 'user:' || v_job.user_id || ':day:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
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

  -- Final post-quota-wait lease & preference recheck before charging quota and admitting send!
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

  -- Insert a NEW scoped unsubscribe token row (never invalidating prior active emails' links!).
  IF p_unsub_token_hash IS NOT NULL AND p_unsub_token_hash ~ '^[0-9a-f]{64}$' THEN
    INSERT INTO app.email_unsubscribe_tokens (id, user_id, token_hash, issued_at, expires_at)
    VALUES (
      gen_random_uuid(),
      v_user.id,
      p_unsub_token_hash,
      v_now,
      v_now + make_interval(days => GREATEST(1, LEAST(p_unsub_ttl_days, 365)))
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

-- 6d. Canonical-locked, fresh-lease-revalidated email delivery finalisation.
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

  -- Canonical relative order matching reserve_email_delivery: delivery -> background_jobs.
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

  -- Lock job row and re-verify active lease with fresh post-lock clock_timestamp()!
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

  -- Convert an exhausted definitive retryable failure into terminal permanent_failure.
  -- Ambiguous outcomes remain strictly 'ambiguous' (never auto-retried or rewritten).
  IF v_safe_outcome = 'retryable_failure' AND v_del.attempt_count >= v_del.max_attempts THEN
    v_safe_outcome := 'permanent_failure';
    v_safe_err := COALESCE(v_safe_err, 'MAX_ATTEMPTS_EXHAUSTED');
  END IF;

  UPDATE app.notification_deliveries
  SET status = v_safe_outcome,
      accepted_at = CASE WHEN v_safe_outcome = 'accepted' THEN v_now ELSE NULL END,
      next_attempt_at = CASE
        WHEN v_safe_outcome = 'retryable_failure'
          THEN v_now + make_interval(secs => GREATEST(1, COALESCE(p_retry_delay_ms, 5000))::double precision / 1000.0)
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

-- 6e. Bounded cleanup for expired email delivery quota buckets.
CREATE OR REPLACE FUNCTION app.cleanup_old_notification_quotas(
  p_batch_size integer DEFAULT 100
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 100), 500));
  v_deleted integer := 0;
BEGIN
  WITH victims AS (
    SELECT bucket_key
    FROM app.email_delivery_quotas
    WHERE window_end < clock_timestamp() - interval '1 day'
    ORDER BY window_end ASC
    LIMIT v_limit
  )
  DELETE FROM app.email_delivery_quotas q
  USING victims v
  WHERE q.bucket_key = v.bucket_key;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END
$$;

-- 6f. Bounded cleanup for expired or revoked unsubscribe token hashes.
CREATE OR REPLACE FUNCTION app.cleanup_expired_unsubscribe_tokens(
  p_batch_size integer DEFAULT 100
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 100), 500));
  v_deleted integer := 0;
BEGIN
  WITH victims AS (
    SELECT id
    FROM app.email_unsubscribe_tokens
    WHERE expires_at < clock_timestamp() - interval '7 days'
       OR (revoked_at IS NOT NULL AND revoked_at < clock_timestamp() - interval '7 days')
    ORDER BY expires_at ASC
    LIMIT v_limit
  )
  DELETE FROM app.email_unsubscribe_tokens t
  USING victims v
  WHERE t.id = v.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END
$$;

-- 6g. Public read-only unsubscribe token check (zero mutation, zero account enumeration).
CREATE OR REPLACE FUNCTION app.lookup_email_unsubscribe_token(
  p_token_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_expires_at timestamptz(3);
  v_revoked_at timestamptz(3);
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;

  SELECT t.expires_at, t.revoked_at
  INTO v_expires_at, v_revoked_at
  FROM app.email_unsubscribe_tokens t
  WHERE t.token_hash = p_token_hash;

  IF NOT FOUND OR v_revoked_at IS NOT NULL THEN
    RETURN 'invalid';
  END IF;

  IF v_expires_at <= clock_timestamp() THEN
    RETURN 'expired';
  END IF;

  RETURN 'valid';
END
$$;

-- 6h. Canonical-locked explicit POST unsubscribe confirmation (idempotent, zero enumeration).
CREATE OR REPLACE FUNCTION app.confirm_email_unsubscribe_token(
  p_token_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_user_id text;
  v_tok record;
  v_now timestamptz(3);
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;

  -- Non-locking lookup to obtain owner ID for canonical lock ordering.
  SELECT t.user_id INTO v_user_id
  FROM app.email_unsubscribe_tokens t
  WHERE t.token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;

  -- Canonical lock order: users -> user_preferences -> email_unsubscribe_tokens.
  PERFORM 1 FROM app.users u WHERE u.id = v_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'invalid';
  END IF;

  PERFORM 1 FROM app.user_preferences p WHERE p.user_id = v_user_id FOR UPDATE;

  SELECT t.id, t.expires_at, t.revoked_at, t.consumed_at
  INTO v_tok
  FROM app.email_unsubscribe_tokens t
  WHERE t.token_hash = p_token_hash AND t.user_id = v_user_id
  FOR UPDATE;

  v_now := date_trunc('milliseconds', clock_timestamp());

  IF NOT FOUND OR v_tok.revoked_at IS NOT NULL THEN
    RETURN 'invalid';
  END IF;

  IF v_tok.expires_at <= v_now THEN
    RETURN 'expired';
  END IF;

  -- Keep revoked_at NULL on this confirming token so repeated clicks while still opted out
  -- remain idempotent; explicitly changing consent in Settings revokes all prior tokens.
  UPDATE app.email_unsubscribe_tokens
  SET consumed_at = COALESCE(consumed_at, v_now)
  WHERE id = v_tok.id;

  INSERT INTO app.user_preferences (user_id, timezone, email_reminders_enabled, email_unsubscribe_updated_at, updated_at)
  VALUES (v_user_id, 'UTC', false, v_now, v_now)
  ON CONFLICT (user_id) DO UPDATE
  SET email_reminders_enabled = false,
      email_unsubscribe_updated_at = v_now,
      updated_at = v_now;

  RETURN 'unsubscribed';
END
$$;

-- 6i. Authenticated helper to revoke all unrevoked unsubscribe tokens on explicit consent change.
CREATE OR REPLACE FUNCTION app.revoke_user_unsubscribe_tokens(
  p_user_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_current_uid text := NULLIF(btrim(COALESCE(current_setting('app.current_user_id', true), '')), '');
  v_revoked integer := 0;
  v_now timestamptz(3) := date_trunc('milliseconds', clock_timestamp());
BEGIN
  IF v_current_uid IS NULL
     OR p_user_id IS NULL
     OR btrim(p_user_id) = ''
     OR p_user_id IS DISTINCT FROM v_current_uid THEN
    RAISE EXCEPTION 'Forbidden unsubscribe token revocation' USING ERRCODE = '42501';
  END IF;

  UPDATE app.email_unsubscribe_tokens
  SET revoked_at = v_now
  WHERE user_id = v_current_uid
    AND revoked_at IS NULL;

  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  RETURN v_revoked;
END
$$;

-- 7. Strict least-privilege table & function grants.
REVOKE ALL ON TABLE app.notifications FROM PUBLIC;
REVOKE ALL ON TABLE app.notification_deliveries FROM PUBLIC;
REVOKE ALL ON TABLE app.email_delivery_quotas FROM PUBLIC;
REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM PUBLIC;

REVOKE ALL ON FUNCTION app.discover_due_reminders(integer, boolean, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.deliver_in_app_notification(uuid, uuid, text, uuid, uuid, integer, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.reserve_email_delivery(uuid, uuid, text, uuid, uuid, integer, bigint, integer, integer, integer, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.finalize_email_delivery(uuid, uuid, text, uuid, uuid, text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cleanup_old_notification_quotas(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cleanup_expired_unsubscribe_tokens(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lookup_email_unsubscribe_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.confirm_email_unsubscribe_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.revoke_user_unsubscribe_tokens(text) FROM PUBLIC;

DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker' END;
  migrator_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_migrator'
    ELSE 'saved_resources_migrator' END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = migrator_role) THEN
    EXECUTE 'DROP POLICY IF EXISTS pol_email_quotas_definer_all ON app.email_delivery_quotas';
    EXECUTE format('CREATE POLICY pol_email_quotas_definer_all ON app.email_delivery_quotas FOR ALL TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_email_unsub_tokens_definer_all ON app.email_unsubscribe_tokens';
    EXECUTE format('CREATE POLICY pol_email_unsub_tokens_definer_all ON app.email_unsubscribe_tokens FOR ALL TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_notifications_definer_select ON app.notifications';
    EXECUTE 'DROP POLICY IF EXISTS pol_notifications_definer_insert ON app.notifications';
    EXECUTE format('CREATE POLICY pol_notifications_definer_select ON app.notifications FOR SELECT TO %I USING (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_notifications_definer_insert ON app.notifications FOR INSERT TO %I WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_notif_deliveries_definer_all ON app.notification_deliveries';
    EXECUTE format('CREATE POLICY pol_notif_deliveries_definer_all ON app.notification_deliveries FOR ALL TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_reminders_s12_definer_select ON app.reminders';
    EXECUTE 'DROP POLICY IF EXISTS pol_reminders_s12_definer_update ON app.reminders';
    EXECUTE format('CREATE POLICY pol_reminders_s12_definer_select ON app.reminders FOR SELECT TO %I USING (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_reminders_s12_definer_update ON app.reminders FOR UPDATE TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_resources_s12_definer_select ON app.resources';
    EXECUTE 'DROP POLICY IF EXISTS pol_resources_s12_definer_update ON app.resources';
    EXECUTE format('CREATE POLICY pol_resources_s12_definer_select ON app.resources FOR SELECT TO %I USING (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_resources_s12_definer_update ON app.resources FOR UPDATE TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_s12_definer_select ON app.user_preferences';
    EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_s12_definer_insert ON app.user_preferences';
    EXECUTE 'DROP POLICY IF EXISTS pol_user_prefs_s12_definer_update ON app.user_preferences';
    EXECUTE format('CREATE POLICY pol_user_prefs_s12_definer_select ON app.user_preferences FOR SELECT TO %I USING (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_user_prefs_s12_definer_insert ON app.user_preferences FOR INSERT TO %I WITH CHECK (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_user_prefs_s12_definer_update ON app.user_preferences FOR UPDATE TO %I USING (true) WITH CHECK (true)', migrator_role);

    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_select ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_insert ON app.background_jobs';
    EXECUTE 'DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_update ON app.background_jobs';
    EXECUTE format('CREATE POLICY pol_bg_jobs_s12_definer_select ON app.background_jobs FOR SELECT TO %I USING (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_bg_jobs_s12_definer_insert ON app.background_jobs FOR INSERT TO %I WITH CHECK (true)', migrator_role);
    EXECUTE format('CREATE POLICY pol_bg_jobs_s12_definer_update ON app.background_jobs FOR UPDATE TO %I USING (true) WITH CHECK (true)', migrator_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.notifications FROM %I', app_role);
    EXECUTE format('GRANT SELECT, DELETE ON TABLE app.notifications TO %I', app_role);
    EXECUTE format('GRANT UPDATE (read_at) ON TABLE app.notifications TO %I', app_role);

    EXECUTE format('REVOKE ALL ON TABLE app.notification_deliveries FROM %I', app_role);
    EXECUTE format('GRANT SELECT ON TABLE app.notification_deliveries TO %I', app_role);

    EXECUTE format('REVOKE ALL ON TABLE app.email_delivery_quotas FROM %I', app_role);
    EXECUTE format('REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM %I', app_role);

    EXECUTE format('GRANT EXECUTE ON FUNCTION app.lookup_email_unsubscribe_token(text) TO %I', app_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.confirm_email_unsubscribe_token(text) TO %I', app_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.revoke_user_unsubscribe_tokens(text) TO %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.discover_due_reminders(integer, boolean, integer, integer) FROM %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.deliver_in_app_notification(uuid, uuid, text, uuid, uuid, integer, bigint) FROM %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.reserve_email_delivery(uuid, uuid, text, uuid, uuid, integer, bigint, integer, integer, integer, text, text, integer) FROM %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.finalize_email_delivery(uuid, uuid, text, uuid, uuid, text, text, text, integer) FROM %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.cleanup_old_notification_quotas(integer) FROM %I', app_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.cleanup_expired_unsubscribe_tokens(integer) FROM %I', app_role);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format('REVOKE ALL ON TABLE app.notifications FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON TABLE app.notification_deliveries FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON TABLE app.email_delivery_quotas FROM %I', worker_role);
    EXECUTE format('REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM %I', worker_role);

    EXECUTE format('GRANT EXECUTE ON FUNCTION app.discover_due_reminders(integer, boolean, integer, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.deliver_in_app_notification(uuid, uuid, text, uuid, uuid, integer, bigint) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.reserve_email_delivery(uuid, uuid, text, uuid, uuid, integer, bigint, integer, integer, integer, text, text, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.finalize_email_delivery(uuid, uuid, text, uuid, uuid, text, text, text, integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.cleanup_old_notification_quotas(integer) TO %I', worker_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.cleanup_expired_unsubscribe_tokens(integer) TO %I', worker_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.lookup_email_unsubscribe_token(text) FROM %I', worker_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.confirm_email_unsubscribe_token(text) FROM %I', worker_role);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION app.revoke_user_unsubscribe_tokens(text) FROM %I', worker_role);
  END IF;
END
$$;

-- Advance readiness marker to Stage 12.
UPDATE app.foundation_metadata
SET stage_version = 'stage-12', applied_at = now()
WHERE id = 1;

-- Down Migration
-- Reverts Stage 12 tables, functions, policies, and preference columns while preserving Stage 01-11 data.
UPDATE app.foundation_metadata
SET stage_version = 'stage-11', applied_at = now()
WHERE id = 1;

DROP FUNCTION IF EXISTS app.revoke_user_unsubscribe_tokens(text);
DROP FUNCTION IF EXISTS app.confirm_email_unsubscribe_token(text);
DROP FUNCTION IF EXISTS app.lookup_email_unsubscribe_token(text);
DROP FUNCTION IF EXISTS app.cleanup_expired_unsubscribe_tokens(integer);
DROP FUNCTION IF EXISTS app.cleanup_old_notification_quotas(integer);
DROP FUNCTION IF EXISTS app.finalize_email_delivery(uuid, uuid, text, uuid, uuid, text, text, text, integer);
DROP FUNCTION IF EXISTS app.reserve_email_delivery(uuid, uuid, text, uuid, uuid, integer, bigint, integer, integer, integer, text, text, integer);
DROP FUNCTION IF EXISTS app.deliver_in_app_notification(uuid, uuid, text, uuid, uuid, integer, bigint);
DROP FUNCTION IF EXISTS app.discover_due_reminders(integer, boolean, integer, integer);

DROP TABLE IF EXISTS app.email_delivery_quotas;
DROP TABLE IF EXISTS app.notification_deliveries;
DROP TABLE IF EXISTS app.notifications;
DROP TABLE IF EXISTS app.email_unsubscribe_tokens;

DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_update ON app.background_jobs;
DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_insert ON app.background_jobs;
DROP POLICY IF EXISTS pol_bg_jobs_s12_definer_select ON app.background_jobs;
DROP POLICY IF EXISTS pol_user_prefs_s12_definer_update ON app.user_preferences;
DROP POLICY IF EXISTS pol_user_prefs_s12_definer_insert ON app.user_preferences;
DROP POLICY IF EXISTS pol_user_prefs_s12_definer_select ON app.user_preferences;
DROP POLICY IF EXISTS pol_resources_s12_definer_update ON app.resources;
DROP POLICY IF EXISTS pol_resources_s12_definer_select ON app.resources;
DROP POLICY IF EXISTS pol_reminders_s12_definer_update ON app.reminders;
DROP POLICY IF EXISTS pol_reminders_s12_definer_select ON app.reminders;

ALTER TABLE app.user_preferences
  DROP COLUMN IF EXISTS email_unsubscribe_updated_at,
  DROP COLUMN IF EXISTS email_reminders_enabled,
  DROP COLUMN IF EXISTS in_app_reminders_enabled;
