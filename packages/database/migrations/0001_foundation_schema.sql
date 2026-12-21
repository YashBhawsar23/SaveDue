-- Up Migration
CREATE SCHEMA IF NOT EXISTS app;

-- Stage 02 infrastructure marker only.
-- No user, session, resource, category, tag, note, reminder, notification,
-- job, AI, or subscription tables are created in Stage 02.
CREATE TABLE IF NOT EXISTS app.foundation_metadata (
  id smallint PRIMARY KEY CHECK (id = 1),
  stage_version text NOT NULL CHECK (char_length(stage_version) BETWEEN 1 AND 64),
  applied_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app.foundation_metadata (id, stage_version)
VALUES (1, 'stage-02')
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saved_resources_app') THEN
    GRANT SELECT ON TABLE app.foundation_metadata TO saved_resources_app;
  END IF;
END
$$;

-- Down Migration
DROP TABLE IF EXISTS app.foundation_metadata;
