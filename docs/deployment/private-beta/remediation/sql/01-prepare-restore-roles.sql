-- Managed PostgreSQL (e.g. Neon Free PostgreSQL 18) **RESTORE DESTINATION ONLY**
-- Prepares the 4 least-privilege roles and database-level privileges WITHOUT creating
-- schema `app`, so `pg_restore --exit-on-error --single-transaction` restores the full
-- schema `app`, ownership, ACLs, FORCE RLS policies, and SECURITY DEFINER grants cleanly.
--
-- For a BRAND-NEW empty install using migrations instead of restore, run
-- `01-provision-managed-pg-roles.sql` instead.
--
-- Run ONLY via direct owner connection (e.g. `neondb_owner`) on a brand-new empty database.
-- Do NOT create these roles through Neon Console UI/CLI/API (UI roles receive `BYPASSRLS`).

CREATE ROLE saved_resources_migrator
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_MIGRATOR_PASSWORD>';

CREATE ROLE saved_resources_app
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_RUNTIME_PASSWORD>';

CREATE ROLE saved_resources_worker
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_WORKER_PASSWORD>';

CREATE ROLE saved_resources_owner
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_OWNER_PASSWORD>';

-- Lock down PUBLIC and grant minimal database connectivity (replace `<DB_NAME>`, e.g. `neondb`).
REVOKE ALL ON DATABASE "<DB_NAME>" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

GRANT CONNECT, CREATE, TEMPORARY ON DATABASE "<DB_NAME>" TO saved_resources_migrator;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_app;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_worker;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_owner;

-- INTENTIONALLY DO NOT CREATE SCHEMA `app` HERE.
-- Next step: restore the encrypted full-ACL backup into `<DB_NAME>` via:
--   BACKUP_PASSPHRASE="..." DATABASE_BACKUP_URL="postgresql://neondb_owner:<pw>@<direct-neon-host>/<DB_NAME>?sslmode=verify-full" \
--     node scripts/db-prod-backup.mjs restore --in=/off-repo/path/backup.dump.enc --confirm-production-restore
--
-- After restore completes, run `02-verify-privileges-and-rls.sql` to verify!
