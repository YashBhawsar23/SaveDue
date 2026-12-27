# 05 — Database and Migration Readiness

## Migration Inspection (`0001`–`0006`)

| Migration                              | Objects Created / Altered                                                                 | Role / Privilege Assumption                                                | Managed PG Compatibility |
| -------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------ |
| `0001_foundation_schema.sql`           | `app` schema, `app.foundation_metadata`                                                   | Grants `SELECT` to `saved_resources_app` if role exists                    | Compatible               |
| `0002_protect_foundation_metadata.sql` | Revokes write access on `app.pgmigrations` & `app.foundation_metadata`                    | Revokes from `PUBLIC` & `saved_resources_app` / `saved_resources_test_app` | Compatible               |
| `0003_auth_and_user_preferences.sql`   | `users`, `sessions`, `accounts`, `verifications`, `rate_limits`, `user_preferences` (RLS) | `ENABLE` + `FORCE ROW LEVEL SECURITY`; DML grants to `saved_resources_app` | Compatible               |
| `0004_core_resources.sql`              | `app.resources` (RLS), uniqueness & created/id indexes                                    | `ENABLE` + `FORCE ROW LEVEL SECURITY`; DML grants to `saved_resources_app` | Compatible               |
| `0005_resource_organisation.sql`       | `categories`, `tags`, `resource_tags`, `personal_notes` (RLS), `resources.category_id`    | **Hardcodes** `saved_resources_app` (unless DB=`saved_resources_test`)     | **Pre-create role!**     |
| `0006_resource_search.sql`             | 3 composite/expression B-tree indexes on `app.resources`; marker `'stage-07'`             | Additive DDL only; no extensions (`pg_trgm`/`pgvector` NOT used)           | Compatible               |

## Critical Provisioning Invariant (`DEPLOY-03`)

- **Do NOT run `scripts/db-bootstrap-roles.mjs` against Neon.** That script strictly rejects non-loopback hosts, requires `current_setting('data_directory')`, and demands full `rolsuper` superuser privilege — by design, to protect local clusters.
- **Managed PostgreSQL provisioning sequence:**
  1. Create a Neon Free project explicitly selecting **PostgreSQL 18**.
  2. Connect using Neon's project owner role (`neondb_owner`, member of `neon_superuser` — **used ONLY for one-time role creation and running `node-pg-migrate`, NEVER as `DATABASE_URL`**).
  3. Create a dedicated runtime role **strictly via raw SQL** (do NOT create it via Neon Console/CLI, which auto-grants `neon_superuser` + `BYPASSRLS`!):
     ```sql
     CREATE ROLE saved_resources_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT PASSWORD '<strong-random-password>';
     ```
  4. Grant minimal `CONNECT` on the database and `USAGE` on schema `app` (after schema `app` exists).
  5. Run `DATABASE_MIGRATION_URL=<owner-direct-url> npm run db:migrate` (use Neon's **direct** non-pooled endpoint for migrations so advisory locks and DDL execute cleanly).
  6. Verify `rolsuper = false`, `rolbypassrls = false`, zero DDL rights, zero access to `app.pgmigrations`, `SELECT`-only on `app.foundation_metadata`, and `FORCE ROW LEVEL SECURITY` active on all 6 user-owned tables.
  7. Set `DATABASE_URL` in Render to `saved_resources_app` (TLS `sslmode=require`).

## Compatibility Checklist

- **Transaction-local `app.current_user_id`:** Supported on Neon direct connections. If using Neon's PgBouncer **transaction pooling** endpoint later, verify `SET LOCAL` inside `BEGIN ... COMMIT` (already how `withUserTransaction` operates) — note session-level advisory locks (`pg_advisory_lock`) require direct connections during migrations.
- **Advisory locks:** Supported on Neon direct endpoint (use direct URL for `db:migrate`).
- **TLS:** Neon enforces TLS (`?sslmode=require`).
- **Storage quota:** 1 GB on Neon Free vs ~24 MB for 1,000 synthetic rich rows — ample headroom for private beta.
- **Backups:** Neon Free keeps only **6 hours** of PITR history. Schedule periodic local encrypted `pg_dump` exports before storing irreplaceable data.
