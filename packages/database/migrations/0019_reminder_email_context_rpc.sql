-- Up Migration
-- Enhanced Reminder Emails: function-only SECURITY DEFINER context lookup for
-- `reminder.send_email` jobs.
--
-- Security & compatibility invariants:
-- 1. Zero table alterations, zero new columns, zero email-format preference fields.
-- 2. Zero changes to `app.reserve_email_delivery(...)` signature (100% rolling-deploy
--    and rollback compatible with prior worker builds).
-- 3. Zero new table-level grants or RLS relaxations for `saved_resources_worker`.
-- 4. Strictly verifies active leased `reminder.send_email` job, `processing` delivery
--    fence token, matching owner/resource, active resource, matching scheduled reminder,
--    and current recipient eligibility (verified, non-empty email matching the reserved
--    recipient, and `email_reminders_enabled = true`) before returning strictly
--    public/saved display fields.
-- 5. Never reads `app.personal_notes`, `readable_text`, `app.resource_enrichments`,
--    `app.sessions`, `app.accounts`, or unrelated users' records.
-- 6. Keeps `app.foundation_metadata.stage_version` at `'stage-12'`.
--
-- Residual race note: if a user disables reminders or confirms unsubscribe after this RPC
-- succeeds and the outbound HTTP provider request has already started, that in-flight
-- request cannot be atomically recalled.

CREATE OR REPLACE FUNCTION app.get_reminder_email_context(
  p_job_id uuid,
  p_lease_token uuid,
  p_worker_id text,
  p_delivery_id uuid,
  p_fence_token uuid,
  p_expected_recipient_email text
)
RETURNS TABLE (
  resource_id uuid,
  user_title text,
  user_description text,
  normalised_url text,
  source_host text,
  extracted_title text,
  extracted_description text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF p_job_id IS NULL
     OR p_lease_token IS NULL
     OR p_worker_id IS NULL
     OR btrim(p_worker_id) = ''
     OR p_delivery_id IS NULL
     OR p_fence_token IS NULL
     OR p_expected_recipient_email IS NULL
     OR btrim(p_expected_recipient_email) = '' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    r.id AS resource_id,
    r.user_title,
    r.user_description,
    r.normalised_url,
    e.source_host,
    e.extracted_title,
    e.extracted_description
  FROM app.background_jobs j
  JOIN app.notification_deliveries d
    ON d.id = p_delivery_id
   AND d.user_id = j.user_id
   AND d.resource_id = j.resource_id
   AND d.channel = 'email'
   AND d.status = 'processing'
   AND d.active_job_id = j.id
   AND d.processing_fence_token = p_fence_token
  JOIN app.users u
    ON u.id = j.user_id
   AND u.email_verified = true
   AND btrim(COALESCE(u.email, '')) <> ''
   AND lower(btrim(u.email)) = lower(btrim(p_expected_recipient_email))
  JOIN app.user_preferences p
    ON p.user_id = j.user_id
   AND p.email_reminders_enabled = true
  JOIN app.reminders rem
    ON rem.id = d.reminder_id
   AND rem.user_id = d.user_id
   AND rem.resource_id = d.resource_id
   AND rem.status = 'scheduled'
   AND rem.version = d.reminder_version
   AND date_trunc('milliseconds', rem.due_at) = date_trunc('milliseconds', d.due_at)
  JOIN app.resources r
    ON r.id = d.resource_id
   AND r.user_id = d.user_id
   AND r.status = 'active'
  LEFT JOIN app.resource_extractions e
    ON e.user_id = r.user_id
   AND e.resource_id = r.id
   AND e.extraction_status IN ('extracted', 'limited')
  WHERE j.id = p_job_id
    AND j.job_type = 'reminder.send_email'
    AND j.status = 'running'
    AND j.lease_token = p_lease_token
    AND j.lease_owner = p_worker_id
    AND j.lease_expires_at > clock_timestamp()
  LIMIT 1;
END
$$;

REVOKE ALL ON FUNCTION app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text) FROM PUBLIC;

DO $$
DECLARE
  app_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app'
  END;
  worker_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_worker'
    ELSE 'saved_resources_worker'
  END;
  owner_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_owner'
    ELSE 'saved_resources_owner'
  END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text) FROM %I',
      app_role
    );
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = owner_role) THEN
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text) FROM %I',
      owner_role
    );
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = worker_role) THEN
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text) TO %I',
      worker_role
    );
  END IF;
END
$$;

-- Down Migration
DROP FUNCTION IF EXISTS app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text);
