# Stage 19 — Managed PostgreSQL, Migrations and Role Isolation

## 1. Neon Free PostgreSQL 18 Provisioning Rule

**Critical caveat:** Roles created via the Neon Console UI, CLI, or API are automatically granted `neon_superuser` (which includes `BYPASSRLS`). SaveDue's Row-Level Security and least-privilege guarantees **require** creating all 4 roles via raw SQL using:

- `docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql`

The 4 roles created strictly with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION` are:

1. `saved_resources_migrator` — owns schema `app` and all tables/functions; used only from the operator's local machine during controlled migrations.
2. `saved_resources_app` — API runtime DML only; zero DDL; zero access to `app.pgmigrations`; subject to `FORCE RLS`.
3. `saved_resources_worker` — background queue, extraction, enrichment, reminder discovery, and notification DML only.
4. `saved_resources_owner` — `SELECT` strictly on `(id, email, email_verified, created_at)` of `app.users`; zero writes; zero access to any other table.

## 2. Controlled Production Migration Execution (`0001`–`0018`)

Run from the operator's local machine using the **direct non-pooled** Neon endpoint (never PgBouncer transaction-pooler mode for DDL/advisory locks):

```bash
DATABASE_MIGRATION_URL="postgresql://saved_resources_migrator:<pw>@<direct-neon-host>/neondb?sslmode=verify-full&channel_binding=require" \
  npm run db:migrate:prod -- up --confirm-production
```

Notes:

- `scripts/db-migrate-prod.mjs` requires explicit `--confirm-production` and verifies `sslmode=verify-full`.
- Historical migrations `0001`–`0018` remain completely unchanged in Stage 19 / 19-R.
- **Post-migration owner grants (`01b-post-migration-owner-grants.sql`):** Historical migration `0017_owner_admin_readonly.sql` auto-applies `saved_resources_owner` grants only on `saved_resources_dev` and `saved_resources_test`. On Neon (`neondb`), run `docs/deployment/private-beta/remediation/sql/01b-post-migration-owner-grants.sql` immediately after `db:migrate:prod` and before `02-verify-privileges-and-rls.sql`.
- Expected readiness marker in `app.foundation_metadata` after `0001`–`0018`: `'stage-12'`.

## 3. Post-Migration Read-Only Privilege & RLS Verification

Execute `docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql` after migrating and confirm:

1. All 4 roles report `false` for `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolbypassrls`, `rolinherit`, `rolreplication`.
2. Zero privileged role memberships in `pg_auth_members`.
3. All `app` tables owned by `saved_resources_migrator`.
4. All 15 user-scoped/protected tables show `rls_enabled = true` and `rls_forced = true`: `user_preferences`, `resources`, `categories`, `tags`, `resource_tags`, `personal_notes`, `background_jobs`, `resource_extractions`, `resource_enrichments`, `ai_usage_ledger`, `reminders`, `email_unsubscribe_tokens`, `notifications`, `notification_deliveries`, `email_delivery_quotas`.
5. `saved_resources_app`, `saved_resources_worker`, and `saved_resources_owner` have `false` for `app.pgmigrations` access and `CREATE` on schemas `app` and `public`.
6. `saved_resources_owner` reports `extra_users_columns_readable = 0`, `owner_users_write_priv = false`, `owner_other_table_privs = 0`.
7. `app.foundation_metadata.stage_version = 'stage-12'`.
8. All 9 Stage 18 additive indexes from migration `0018` exist.

## 4. TLS Requirement

`validateProductionDatabaseUrl()` (called by `packages/database/src/pool.ts` and `apps/api/src/index.ts`) rejects production URLs without exactly one `sslmode=verify-full`, forbids ambiguous `ssl` parameters or `uselibpqcompat`, and enforces `rejectUnauthorized: true` + `minVersion: "TLSv1.2"`.

## 5. Actual Live Neon Provisioning Record & Managed PG 18 Compatibility Findings

Completed on **Neon Free** (organisation `org-sweet-star-37385443`, project `royal-bread-71564478`, branch `production`, database `neondb`, AWS Asia Pacific — Singapore, PostgreSQL `18.7`, direct non-pooled endpoint, TLS `1.3`). No credentials, passwords, or connection URLs are recorded.

### Verified Outcome

- All `4` restricted roles provisioned (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION`), `0` role memberships in `pg_auth_members`.
- Schema `app` owned by `saved_resources_migrator`; `PUBLIC` revoked on database `neondb`, schema `public`, and schema `app`.
- All `18` migrations (`0001`–`0018`, latest `0018_stage18_performance_indexes`) applied cleanly; `0` pending.
- Post-migration grants (`01b-post-migration-owner-grants.sql`) applied as `saved_resources_migrator`.
- All `15` `FORCE RLS` tables enabled and forced, `0` `SECURITY DEFINER` functions executable by `PUBLIC`, `0` excessive `saved_resources_owner` table/column/function/sequence privileges, readiness marker `'stage-12'`, and `9/9` Stage 18 performance indexes verified (`STEP 9B & ALL RUNTIME ROLE CHECKS PASSED`).
- Separate TLS runtime connections verified read-only for `saved_resources_app`, `saved_resources_worker`, and `saved_resources_owner` (expected `42501` denials confirmed).

### Managed PostgreSQL 18 Compatibility Findings & Resolutions

1. **Separated role vs. schema provisioning (`createrole_self_grant` restriction):**
   - On Neon, `neondb_owner` is a non-superuser role without `SET ROLE` on newly created roles, so `CREATE SCHEMA app AUTHORIZATION saved_resources_migrator` fails with `ERROR: must be able to SET ROLE "saved_resources_migrator"`.
   - **Verified procedure:** Create the `4` restricted roles as `NOLOGIN`, revoke `PUBLIC`, and grant database-level privileges as `neondb_owner` → set passwords & enable `LOGIN` → connect **directly** as `saved_resources_migrator` to execute `CREATE SCHEMA app`, schema grants, `ALTER DEFAULT PRIVILEGES`, `db:migrate:prod`, `01b-post-migration-owner-grants.sql`, and `02-verify-privileges-and-rls.sql`.
   - Never grant `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, or `neon_superuser` to any SaveDue role.
2. **Neon rejects `psql` pre-hashed `\password` (`HTTP 400: Neon only supports being given plaintext passwords`):**
   - **Verified procedure:** Initialize existing `NOLOGIN` roles over TLS `verify-full` stdin using ephemeral in-memory CSPRNG temporary passwords (zero echo, zero CLI args, zero disk writes), immediately reset all `4` passwords via **Neon Console → Roles → Reset password** (never "Create role"), reverify attributes/`0` memberships/DB privileges before enabling `LOGIN`, and URL-encode provider-generated passwords (`[Uri]::EscapeDataString`).
3. **Windows `psql` CA bundle & `channel_binding` note:**
   - Pass `-X` to `psql` to ignore local startup files, and set `PGSSLROOTCERT` (plus `NODE_EXTRA_CA_CERTS` for Node.js `db:migrate:prod`), `PGSSLMODE=verify-full`, and `PGCHANNELBINDING=require`.
   - `psql` (`libpq 18.6`) enforces both `sslmode=verify-full` and `channel_binding=require`; `pg@8.23.1` enforces `sslmode=verify-full` + TLS 1.2+ via `validateProductionDatabaseUrl()` (channel binding in `pg` is controlled by the JS client option `enableChannelBinding`).
4. **PostgreSQL query-planner predicate reordering on privilege checks:**
   - Live Neon PG `18.7` threw `ERROR: "pgmigrations_pkey" is not a sequence` when the planner evaluated `has_sequence_privilege(current_user, c.oid, ...)` before `c.relkind = 'S'`.
   - **Fix:** Wrapped relation-type-specific and attribute-specific privilege checks in relation-identity `CASE WHEN ... THEN ... ELSE false END` guards in `packages/database/src/config.ts` (`verifyOwnerDatabaseConnection`), `docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql`, and `scripts/db-prod-backup.mjs`, with scan-strategy and non-`app.users` column/dropped-column/sequence regression coverage in `apps/api/src/owner.integration.test.ts`.
5. **Checking `PUBLIC` database privileges:**
   - `has_database_privilege('public', ...)` does not accept `'public'` in PostgreSQL; inspect `pg_database.datacl` via `aclexplode(coalesce(d.datacl, acldefault('d', d.datdba)))` where `grantee = 0`.
