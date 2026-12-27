-- Managed PostgreSQL (e.g. Neon Free PostgreSQL 18) One-Time Provisioning Template
-- **FRESH INSTALL ONLY** — DO NOT run this script against a restore destination because
-- it precreates schema `app`. For full-ACL backup restoration, run
-- `01-prepare-restore-roles.sql` instead (which intentionally leaves schema `app` absent).
-- Covers ALL 4 least-privilege roles required by migrations 0001–0018 (Stages 01–19).
-- Run ONLY via direct owner connection (e.g. `neondb_owner`) in Neon SQL Editor or `psql`.
-- Replace placeholders with distinct 32+ character cryptographically random passwords.
-- NEVER commit actual passwords or run scripts/db-bootstrap-roles.mjs against Neon.
--
-- IMPORTANT (Neon caveat):
-- Do NOT create these roles through the Neon Console, CLI, or API because Neon
-- automatically grants `neon_superuser` (including `BYPASSRLS`) to UI/CLI roles.
-- Roles created strictly via raw SQL below have NO superuser, NO BYPASSRLS, and
-- NO inherited privileged memberships.

-- 1. Dedicated restricted migration role (owns schema `app` and all tables/functions).
CREATE ROLE saved_resources_migrator
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_MIGRATOR_PASSWORD>';

-- 2. Dedicated least-privilege application runtime role (DML only; zero DDL; zero pgmigrations access).
CREATE ROLE saved_resources_app
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_RUNTIME_PASSWORD>';

-- 3. Dedicated least-privilege background worker role (job queue, extractions, enrichments, notifications).
CREATE ROLE saved_resources_worker
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_WORKER_PASSWORD>';

-- 4. Dedicated least-privilege read-only owner administration role (`app.users` allowlist columns only).
CREATE ROLE saved_resources_owner
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION
  PASSWORD '<REPLACE_WITH_UNIQUE_32+_CHAR_OWNER_PASSWORD>';

-- 5. Lock down default PUBLIC privileges and `public` schema (replace `<DB_NAME>`, e.g. `neondb`).
REVOKE ALL ON DATABASE "<DB_NAME>" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

-- 6. Grant minimal database connectivity (replace `<DB_NAME>`, e.g. `neondb`).
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE "<DB_NAME>" TO saved_resources_migrator;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_app;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_worker;
GRANT CONNECT ON DATABASE "<DB_NAME>" TO saved_resources_owner;

-- 7. Create schema `app` owned by the migration role (never by runtime/worker/owner or neondb_owner).
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION saved_resources_migrator;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA app TO saved_resources_migrator;
GRANT USAGE ON SCHEMA app TO saved_resources_app;
GRANT USAGE ON SCHEMA app TO saved_resources_worker;
GRANT USAGE ON SCHEMA app TO saved_resources_owner;

-- 8. Ensure no default privileges leak access to non-migrator roles.
ALTER DEFAULT PRIVILEGES FOR ROLE saved_resources_migrator IN SCHEMA app
  REVOKE ALL ON TABLES FROM PUBLIC, saved_resources_app, saved_resources_worker, saved_resources_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE saved_resources_migrator IN SCHEMA app
  REVOKE ALL ON SEQUENCES FROM PUBLIC, saved_resources_app, saved_resources_worker, saved_resources_owner;
ALTER DEFAULT PRIVILEGES FOR ROLE saved_resources_migrator IN SCHEMA app
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, saved_resources_app, saved_resources_worker, saved_resources_owner;

-- Next step (from local machine, using direct non-pooled URL for saved_resources_migrator):
--   DATABASE_MIGRATION_URL="postgresql://saved_resources_migrator:<pw>@<direct-host>/<DB_NAME>?sslmode=verify-full&channel_binding=require" \
--     npm run db:migrate:prod -- up --confirm-production
--
-- After migrations 0001–0018 complete, run `02-verify-privileges-and-rls.sql` (read-only) to verify!
