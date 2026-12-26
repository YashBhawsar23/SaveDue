-- Up Migration
-- Stage 17.1: Read-only owner administration index and conditional column-level grants.
-- Migrations 0001-0016 remain unchanged.
-- Dedicated owner roles (`saved_resources_owner` / `saved_resources_test_owner`) receive
-- ONLY column-level SELECT (id, email, email_verified, created_at) on app.users.
-- They receive zero access to passwords, sessions, tokens, profile extras (name, image,
-- updated_at), preferences, resources, notes, categories, tags, reminders, notifications,
-- AI outputs, jobs, or write/DDL privileges anywhere.

CREATE INDEX IF NOT EXISTS ix_users_created_at_id
  ON app.users (created_at DESC, id DESC);

DO $$
DECLARE
  v_owner_role text;
BEGIN
  IF current_database() = 'saved_resources_dev' THEN
    v_owner_role := 'saved_resources_owner';
  ELSIF current_database() = 'saved_resources_test' THEN
    v_owner_role := 'saved_resources_test_owner';
  ELSE
    -- Disposable or custom-named databases manage owner role grants separately.
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_owner_role) THEN
    EXECUTE format('GRANT USAGE ON SCHEMA app TO %I', v_owner_role);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA app FROM %I', v_owner_role);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM %I', v_owner_role);
    EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM %I', v_owner_role);
    EXECUTE format(
      'GRANT SELECT (id, email, email_verified, created_at) ON TABLE app.users TO %I',
      v_owner_role
    );
  END IF;
END
$$;

-- Down Migration
DO $$
DECLARE
  v_owner_role text;
BEGIN
  IF current_database() = 'saved_resources_dev' THEN
    v_owner_role := 'saved_resources_owner';
  ELSIF current_database() = 'saved_resources_test' THEN
    v_owner_role := 'saved_resources_test_owner';
  ELSE
    v_owner_role := NULL;
  END IF;

  IF v_owner_role IS NOT NULL AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_owner_role) THEN
    EXECUTE format('REVOKE SELECT ON TABLE app.users FROM %I', v_owner_role);
  END IF;
END
$$;

DROP INDEX IF EXISTS app.ix_users_created_at_id;
