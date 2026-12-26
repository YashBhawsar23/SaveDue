# Stage 17.1 — Database Migration and Least-Privilege Verification

## 1. Migration `0017_owner_admin_readonly.sql`

- **Historical migrations:** `0001`–`0016` remain untouched byte-for-byte.
- **Additive schema change:** Creates composite index `ix_users_created_at_id ON app.users (created_at DESC, id DESC)` to support deterministic keyset pagination and fast ordering without full sorts.
- **Conditional grants:** If `saved_resources_owner` (in `saved_resources_dev`) or `saved_resources_test_owner` (in `saved_resources_test`) exists, revokes all prior grants in schema `app` and grants ONLY:
  - `USAGE ON SCHEMA app`
  - `SELECT (id, email, email_verified, created_at) ON TABLE app.users`
- **Reversibility:** `-- Down Migration` revokes the `app.users` grant (if role exists) and drops `app.ix_users_created_at_id`. Verified in `verify-migration-history.mjs` (both fresh and upgraded databases).

## 2. Role Provisioning (`scripts/db-bootstrap-roles.mjs`)

- Provisions `saved_resources_owner` (dev) and `saved_resources_test_owner` (test) with:
  - `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`
- Enforces **8 pairwise distinct passwords** (`MIGRATOR`, `APP`, `WORKER`, `OWNER` × dev/test).
- Revokes cross-environment database, schema, table, sequence, and function access (including `default privileges` and `pgmigrations`).
- Idempotent across repeated executions.

## 3. Connection Pool Configuration (`packages/database/src/config.ts`)

- `loadOwnerDatabaseConfig`: parses `DATABASE_OWNER_URL`, defaults `poolMax: 2` (max `5`), enforces distinct role from `DATABASE_URL` / `DATABASE_WORKER_URL` / `DATABASE_MIGRATION_URL`, and enforces `sslmode=verify-full` in production.
- `loadTestOwnerDatabaseConfig`: parses `DATABASE_TEST_OWNER_URL`, verifies safe `_test` target, distinct role from dev owner URL and all other test URLs, and matching target database.
- Runtime API creates `ownerPool` ONLY when `OWNER_ADMIN_ENABLED=true`.
