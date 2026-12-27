# 04 — Managed PostgreSQL Provisioning and TLS Hardening

## 1. Strict Verified TLS (`DEPLOY-03`)

Implemented in `packages/database/src/config.ts` and `packages/database/src/pool.ts`:

- `validateProductionDatabaseUrl()` enforces strict TLS when `NODE_ENV=production` or `requireVerifiedTls: true`:
  - Requires `sslmode=verify-full`.
  - Rejects missing, weak, or ambiguous query parameters including `sslmode=require`, `verify-ca`, `prefer`, `allow`, `disable`, `no-verify`, `uselibpqcompat`, `ssl`, `sslcert`, `sslkey`, `sslrootcert`, `host`, `hostaddr`, `port`, and `options`.
  - Returns explicit `pg` SSL options `{ rejectUnauthorized: true, minVersion: "TLSv1.2" }`, insulating production from future `pg` v9.0.0 libpq-semantics changes.
- `loadDatabaseRuntimeConfig()` and `createDatabasePool()` automatically enforce verified TLS in production.

## 2. Production Migration Runner (`scripts/db-migrate-prod.mjs`)

- Added `npm run db:migrate:prod` wired to `scripts/db-migrate-prod.mjs`.
- **Never loads `.env*` files** — reads `DATABASE_MIGRATION_URL` strictly from the explicit environment.
- Requires `--confirm-production` flag before opening a connection.
- Supports `status` and `up` operations only (no destructive `down` / reset commands).
- Rejects Neon pooled hostnames (`-pooler`) so migrations always execute over a direct session connection.
- Enforces `validateProductionDatabaseUrl()` verified TLS (`verify-full`, TLS 1.2+).
- Uses a single pre-verified `pg.Client` checked by `verifyConnectedDatabaseIdentity(..., { requireRestricted: true })` to block superuser, `CREATEDB`, `CREATEROLE`, and `BYPASSRLS` migration roles.
- Never prints connection strings, passwords, or credentials.

## 3. Managed Role SQL Templates

Preserved under `docs/deployment/private-beta/remediation/sql/`:

- `01-provision-managed-pg-roles.sql`: Creates separate non-`neon_superuser` login roles (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION`) for migrations and runtime, revokes default `PUBLIC` database privileges (`REVOKE ALL ON DATABASE "<DB_NAME>" FROM PUBLIC`), locks down `public` schema, assigns schema `app` ownership to the migrator role, and grants minimal `CONNECT`/`USAGE` access to runtime.
- `02-verify-privileges-and-rls.sql`: Read-only verification query checking role attributes, `FORCE ROW LEVEL SECURITY`, `app.pgmigrations` denial, `app.foundation_metadata` read-only enforcement, and column-level `UPDATE` restrictions on `categories`, `tags`, and `personal_notes`.

## 4. Local Managed-Role Simulation Results

Executed against isolated local PostgreSQL `18.6` (`127.0.0.1:55432`) using disposable databases and roles (`sr_drill_migrator`, `sr_drill_app`):

- Applied migrations `0001_foundation_schema` through `0006_resource_search` using restricted `sr_drill_migrator`.
- Both roles confirmed: `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolbypassrls=false`, `rolinherit=false`, `rolreplication=false`.
- Runtime role confirmed: `pgmig_select=false`, `pgmig_insert=false`, `meta_select=true`, `meta_insert=false`, `app_create=false`.
- All **6** RLS-protected tables confirmed `relrowsecurity=true` and `relforcerowsecurity=true`.
- Column-level `UPDATE` count confirmed: **9** columns across `categories`, `tags`, and `personal_notes`.

## 5. Cloud Verification Status

- Live Neon Free PostgreSQL 18 TLS certificate chain verification, `channel_binding=require` handshake, direct vs `-pooler` routing, and real Neon `neon_superuser` exclusion checks are **NOT VERIFIED** pending controlled cloud provisioning.
