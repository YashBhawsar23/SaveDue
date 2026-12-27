-- Read-only privilege, ownership, RLS, and schema verification query set for migrations 0001–0018.
-- Run after applying migrations 0001–0018 to confirm complete least-privilege isolation across all 4 roles.

-- 1. Confirm role attributes (expect super/createdb/createrole/bypassrls/inherit/replication = false for all 4 roles).
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolcanlogin, rolinherit, rolreplication
FROM pg_roles
WHERE rolname IN (
  'saved_resources_migrator',
  'saved_resources_app',
  'saved_resources_worker',
  'saved_resources_owner'
)
ORDER BY rolname;

-- 2. Confirm none of the 4 roles is a member of any privileged role (expect 0 rows).
SELECT r.rolname AS member_role, g.rolname AS granted_role
FROM pg_auth_members m
JOIN pg_roles r ON r.oid = m.member
JOIN pg_roles g ON g.oid = m.roleid
WHERE r.rolname IN (
  'saved_resources_migrator',
  'saved_resources_app',
  'saved_resources_worker',
  'saved_resources_owner'
);

-- 3. Confirm all `app` tables are owned strictly by saved_resources_migrator.
SELECT schemaname, tablename, tableowner
FROM pg_tables
WHERE schemaname = 'app'
ORDER BY tablename;

-- 4. Confirm FORCE ROW LEVEL SECURITY is enabled on ALL user-owned tables (migrations 0001–0018).
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'app'
  AND c.relname IN (
    'user_preferences',
    'resources',
    'categories',
    'tags',
    'resource_tags',
    'personal_notes',
    'background_jobs',
    'resource_extractions',
    'resource_enrichments',
    'ai_usage_ledger',
    'reminders',
    'email_unsubscribe_tokens',
    'notifications',
    'notification_deliveries',
    'email_delivery_quotas'
  )
ORDER BY c.relname;

-- 5. Confirm non-migrator roles have zero access to app.pgmigrations and zero CREATE on schema `app`.
SELECT
  rol,
  has_table_privilege(rol, 'app.pgmigrations', 'SELECT') AS pgmig_select,
  has_table_privilege(rol, 'app.pgmigrations', 'INSERT') AS pgmig_insert,
  has_schema_privilege(rol, 'app', 'CREATE') AS app_schema_create,
  has_schema_privilege(rol, 'public', 'CREATE') AS public_schema_create
FROM unnest(ARRAY['saved_resources_app', 'saved_resources_worker', 'saved_resources_owner']) AS rol;

-- 6. Confirm exact column-level SELECT allowlist for saved_resources_owner on app.users ONLY.
SELECT
  has_column_privilege('saved_resources_owner', 'app.users', 'id', 'SELECT') AS users_id,
  has_column_privilege('saved_resources_owner', 'app.users', 'email', 'SELECT') AS users_email,
  has_column_privilege('saved_resources_owner', 'app.users', 'email_verified', 'SELECT') AS users_verified,
  has_column_privilege('saved_resources_owner', 'app.users', 'created_at', 'SELECT') AS users_created_at,
  (
    SELECT count(*)::int
    FROM pg_attribute a
    WHERE a.attrelid = 'app.users'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND a.attname NOT IN ('id', 'email', 'email_verified', 'created_at')
      AND CASE
        WHEN a.attrelid = 'app.users'::regclass
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND a.attname NOT IN ('id', 'email', 'email_verified', 'created_at')
          THEN has_column_privilege('saved_resources_owner', 'app.users'::regclass, a.attname, 'SELECT')
        ELSE false
      END
  ) AS extra_users_columns_readable,
  has_any_column_privilege('saved_resources_owner', 'app.users'::regclass, 'INSERT, UPDATE, REFERENCES') AS owner_users_write_priv,
  (
    SELECT count(*)::int
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND c.relname <> 'users'
      AND CASE
        WHEN n.nspname = 'app'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND c.relname <> 'users'
          THEN (
            has_any_column_privilege('saved_resources_owner', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') OR
            has_table_privilege('saved_resources_owner', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          )
        ELSE false
      END
  ) AS owner_other_table_privs;

-- 7. Confirm app.foundation_metadata readiness marker equals 'stage-12' (latest stage marker in migrations 0001–0018).
SELECT id, stage_version, applied_at FROM app.foundation_metadata WHERE id = 1;

-- 8. Confirm ALL 9 Stage 18 additive performance indexes exist (migration 0018).
SELECT indexname, tablename
FROM pg_indexes
WHERE schemaname = 'app'
  AND indexname IN (
    'ix_res_ext_pending_auto_enrich',
    'ix_bg_jobs_active_type_user',
    'ix_verifications_value',
    'ix_sessions_created_at',
    'ix_notifications_user_resource',
    'ix_notifications_reminder',
    'ix_notif_deliveries_user_resource',
    'ix_resources_user_active_progress_created',
    'ix_email_unsub_tokens_revoked_at'
  )
ORDER BY indexname;
