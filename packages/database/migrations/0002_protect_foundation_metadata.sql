-- Up Migration
-- Forward corrective migration (FIX-01):
-- Ensure migration tracking metadata (`app.pgmigrations`) has zero runtime privileges,
-- and readiness metadata (`app.foundation_metadata`) is strictly read-only (SELECT only)
-- to runtime roles (`saved_resources_app` and `saved_resources_test_app`).

DO $$
DECLARE
  runtime_role text;
BEGIN
  -- Lock down readiness metadata from PUBLIC first.
  IF to_regclass('app.foundation_metadata') IS NOT NULL THEN
    REVOKE ALL ON TABLE app.foundation_metadata FROM PUBLIC;
  END IF;

  -- Lock down migration history table from PUBLIC.
  IF to_regclass('app.pgmigrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE app.pgmigrations FROM PUBLIC;
  END IF;

  FOREACH runtime_role IN ARRAY ARRAY['saved_resources_app', 'saved_resources_test_app'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime_role) THEN
      IF to_regclass('app.foundation_metadata') IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON TABLE app.foundation_metadata FROM %I', runtime_role);
        EXECUTE format('GRANT SELECT ON TABLE app.foundation_metadata TO %I', runtime_role);
      END IF;

      IF to_regclass('app.pgmigrations') IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON TABLE app.pgmigrations FROM %I', runtime_role);
      END IF;
    END IF;
  END LOOP;
END
$$;

-- Down Migration
-- Deliberately a no-op: do not restore overly broad write privileges on
-- protected migration or readiness metadata during rollback.
SELECT 1;
