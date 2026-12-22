-- Up Migration
-- Stage 03: Authentication, session, verification, rate-limit, and RLS-protected
-- user preferences tables inside the `app` schema.
-- Migrations 0001 and 0002 remain unchanged.
-- Ownership belongs to the migration role (`saved_resources_migrator` /
-- `saved_resources_test_migrator`); runtime roles receive explicit DML grants only.

CREATE TABLE IF NOT EXISTS app.users (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 128),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
  email_verified boolean NOT NULL DEFAULT false,
  image text CHECK (image IS NULL OR char_length(image) <= 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON app.users (lower(email));

CREATE TABLE IF NOT EXISTS app.sessions (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 128),
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  -- Better Auth 1.7.31 stores opaque random session tokens here and HMAC-SHA256 signs
  -- the browser cookie with BETTER_AUTH_SECRET. No raw token is ever exposed in API JSON.
  token text NOT NULL UNIQUE CHECK (char_length(token) BETWEEN 16 AND 512),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ip_address text CHECK (ip_address IS NULL OR char_length(ip_address) <= 128),
  user_agent text CHECK (user_agent IS NULL OR char_length(user_agent) <= 512)
);

CREATE INDEX IF NOT EXISTS ix_sessions_user_id ON app.sessions (user_id);
CREATE INDEX IF NOT EXISTS ix_sessions_expires_at ON app.sessions (expires_at);

CREATE TABLE IF NOT EXISTS app.accounts (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 128),
  account_id text NOT NULL CHECK (char_length(account_id) BETWEEN 1 AND 255),
  provider_id text NOT NULL CHECK (char_length(provider_id) BETWEEN 1 AND 64),
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_accounts_provider_account UNIQUE (provider_id, account_id)
);

CREATE INDEX IF NOT EXISTS ix_accounts_user_id ON app.accounts (user_id);

CREATE TABLE IF NOT EXISTS app.verifications (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 128),
  -- Stored hashed (SHA-256 base64url) when Better Auth `storeIdentifier: "hashed"` is set.
  identifier text NOT NULL CHECK (char_length(identifier) BETWEEN 1 AND 512),
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_verifications_identifier ON app.verifications (identifier);
CREATE INDEX IF NOT EXISTS ix_verifications_expires_at ON app.verifications (expires_at);

CREATE TABLE IF NOT EXISTS app.rate_limits (
  id text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 255),
  key text NOT NULL UNIQUE CHECK (char_length(key) BETWEEN 1 AND 255),
  count integer NOT NULL CHECK (count >= 0),
  last_request bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_rate_limits_last_request ON app.rate_limits (last_request);

-- First user-owned application table protected by PostgreSQL Row-Level Security (RLS).
-- Runtime roles are non-owners and NOBYPASSRLS, and FORCE ROW LEVEL SECURITY ensures
-- default-deny behaviour whenever transaction-local `app.current_user_id` is unset.
CREATE TABLE IF NOT EXISTS app.user_preferences (
  user_id text PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(btrim(timezone)) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_preferences FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pol_user_preferences_select ON app.user_preferences;
DROP POLICY IF EXISTS pol_user_preferences_insert ON app.user_preferences;
DROP POLICY IF EXISTS pol_user_preferences_update ON app.user_preferences;
DROP POLICY IF EXISTS pol_user_preferences_delete ON app.user_preferences;

CREATE POLICY pol_user_preferences_select ON app.user_preferences
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_user_preferences_insert ON app.user_preferences
  FOR INSERT
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_user_preferences_update ON app.user_preferences
  FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

CREATE POLICY pol_user_preferences_delete ON app.user_preferences
  FOR DELETE
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''));

-- Explicit least-privilege DML grants only (no broad default privileges).
DO $$
DECLARE
  runtime_role text;
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['users', 'sessions', 'accounts', 'verifications', 'rate_limits', 'user_preferences'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE app.%I FROM PUBLIC', tbl);
  END LOOP;

  FOREACH runtime_role IN ARRAY ARRAY['saved_resources_app', 'saved_resources_test_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      FOREACH tbl IN ARRAY ARRAY['users', 'sessions', 'accounts', 'verifications', 'rate_limits', 'user_preferences'] LOOP
        EXECUTE format('REVOKE ALL ON TABLE app.%I FROM %I', tbl, runtime_role);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app.%I TO %I', tbl, runtime_role);
      END LOOP;
    END IF;
  END LOOP;
END
$$;

-- Advance readiness marker to Stage 03 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-03', applied_at = now()
WHERE id = 1;

-- Down Migration
UPDATE app.foundation_metadata
SET stage_version = 'stage-02', applied_at = now()
WHERE id = 1;

DROP TABLE IF EXISTS app.user_preferences;
DROP TABLE IF EXISTS app.rate_limits;
DROP TABLE IF EXISTS app.verifications;
DROP TABLE IF EXISTS app.accounts;
DROP TABLE IF EXISTS app.sessions;
DROP TABLE IF EXISTS app.users;
