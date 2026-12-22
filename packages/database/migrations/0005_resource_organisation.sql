-- Up Migration
CREATE TABLE app.categories (
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80 AND octet_length(name) <= 320),
  normalised_name text COLLATE "C" NOT NULL CHECK (char_length(normalised_name) BETWEEN 1 AND 80 AND octet_length(normalised_name) <= 320),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, normalised_name)
);
CREATE INDEX ix_categories_page ON app.categories (user_id, created_at DESC, id DESC);

CREATE TABLE app.tags (
  user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50 AND octet_length(name) <= 200),
  normalised_name text COLLATE "C" NOT NULL CHECK (char_length(normalised_name) BETWEEN 1 AND 50 AND octet_length(normalised_name) <= 200),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, normalised_name)
);
CREATE INDEX ix_tags_page ON app.tags (user_id, created_at DESC, id DESC);

ALTER TABLE app.resources
  ADD CONSTRAINT uq_resource_owner UNIQUE (user_id,id),
  ADD COLUMN category_id uuid,
  ADD CONSTRAINT fk_owner_category FOREIGN KEY (user_id,category_id)
    REFERENCES app.categories(user_id,id) ON DELETE SET NULL (category_id);
CREATE INDEX ix_resource_category ON app.resources(user_id,category_id) WHERE category_id IS NOT NULL;

CREATE TABLE app.resource_tags (
  user_id text NOT NULL,
  resource_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  PRIMARY KEY (user_id,resource_id,tag_id),
  FOREIGN KEY (user_id,resource_id) REFERENCES app.resources(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,tag_id) REFERENCES app.tags(user_id,id) ON DELETE CASCADE
);
CREATE INDEX ix_tag_resources ON app.resource_tags(user_id,tag_id,resource_id);

CREATE TABLE app.personal_notes (
  user_id text NOT NULL,
  resource_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000 AND octet_length(body) <= 20000),
  PRIMARY KEY (user_id,resource_id),
  FOREIGN KEY (user_id,resource_id) REFERENCES app.resources(user_id,id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
  runtime_role text := CASE current_database()
    WHEN 'saved_resources_test' THEN 'saved_resources_test_app'
    ELSE 'saved_resources_app' END;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','tags','resource_tags','personal_notes'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($policy$CREATE POLICY owner_only ON app.%I FOR ALL
      USING (user_id = NULLIF(current_setting('app.current_user_id', true), ''))
      WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), ''))$policy$, t);
    EXECUTE format('REVOKE ALL ON app.%I FROM PUBLIC', t);
    EXECUTE format('REVOKE ALL ON app.%I FROM %I', t, runtime_role);
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON app.%I TO %I', t, runtime_role);
    IF t IN ('categories','tags') THEN
      EXECUTE format('GRANT UPDATE(name,normalised_name,version,updated_at) ON app.%I TO %I', t,runtime_role);
    ELSIF t = 'personal_notes' THEN
      EXECUTE format('GRANT UPDATE(body) ON app.%I TO %I', t,runtime_role);
    END IF;
  END LOOP;
END
$$;

UPDATE app.foundation_metadata SET stage_version='stage-05', applied_at=now() WHERE id=1;

-- Down Migration
-- Removes all organisation data. Retains resources and accounts.
DROP TABLE app.personal_notes, app.resource_tags;
ALTER TABLE app.resources DROP COLUMN category_id, DROP CONSTRAINT uq_resource_owner;
DROP TABLE app.categories, app.tags;
UPDATE app.foundation_metadata SET stage_version='stage-04', applied_at=now() WHERE id=1;
