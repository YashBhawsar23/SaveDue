-- Up Migration
-- Stage 04: Core link and resource management table (`app.resources`).
-- Strictly additive; migrations 0001, 0002, and 0003 remain unchanged.
-- Ownership belongs to the migration role (`saved_resources_migrator` /
-- `saved_resources_test_migrator`); runtime roles receive explicit DML grants only.
-- Row-Level Security is ENABLED and FORCED using transaction-local `app.current_user_id`.

CREATE TABLE IF NOT EXISTS app.resources (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  original_url text NOT NULL CHECK (
    octet_length(original_url) BETWEEN 1 AND 2048
    AND original_url ~* '^https?://'
  ),
  normalised_url text NOT NULL CHECK (
    octet_length(normalised_url) BETWEEN 1 AND 2048
    AND normalised_url ~ '^https?://'
  ),
  user_title text CHECK (
    user_title IS NULL
    OR char_length(user_title) BETWEEN 1 AND 300
  ),
  user_description text CHECK (
    user_description IS NULL
    OR char_length(user_description) BETWEEN 1 AND 5000
  ),
  is_favourite boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  processing_status text NOT NULL DEFAULT 'manual' CHECK (processing_status IN ('manual')),
  archived_at timestamptz(3),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT chk_resources_archived_at_consistency CHECK (
    (status = 'archived' AND archived_at IS NOT NULL)
    OR (status = 'active' AND archived_at IS NULL)
  )
);

-- Owner-scoped uniqueness & duplicate detection (includes active + archived rows).
-- Worst-case tuple size: user_id (<= 128 B) + normalised_url (<= 2048 B) = 2176 B < 2704 B btree limit.
CREATE UNIQUE INDEX IF NOT EXISTS uq_resources_user_normalised_url
  ON app.resources (user_id, normalised_url);

-- Deterministic newest-first keyset pagination & efficient ON DELETE CASCADE lookups by user_id.
CREATE INDEX IF NOT EXISTS ix_resources_user_created_id
  ON app.resources (user_id, created_at DESC, id DESC);

-- Mandatory Row-Level Security (default-deny whenever transaction-local context is unset).
ALTER TABLE app.resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.resources FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_resources_select ON app.resources;
DROP POLICY IF EXISTS pol_resources_insert ON app.resources;
DROP POLICY IF EXISTS pol_resources_update ON app.resources;
DROP POLICY IF EXISTS pol_resources_delete ON app.resources;

CREATE POLICY pol_resources_select ON app.resources
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_resources_insert ON app.resources
  FOR INSERT
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_resources_update ON app.resources
  FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_resources_delete ON app.resources
  FOR DELETE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

-- Explicit least-privilege DML grants only (never grant to PUBLIC).
REVOKE ALL ON TABLE app.resources FROM PUBLIC;

DO $$
DECLARE
  runtime_role text;
BEGIN
  FOREACH runtime_role IN ARRAY ARRAY['saved_resources_app', 'saved_resources_test_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE app.resources FROM %I', runtime_role);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app.resources TO %I', runtime_role);
    END IF;
  END LOOP;
END
$$;

-- Advance readiness marker to Stage 04 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-04', applied_at = now()
WHERE id = 1;

-- Down Migration
-- WARNING: Rolling back Stage 04 drops `app.resources` and permanently destroys stored resources.
UPDATE app.foundation_metadata
SET stage_version = 'stage-03', applied_at = now()
WHERE id = 1;

DROP TABLE IF EXISTS app.resources;
