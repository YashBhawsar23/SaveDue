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
