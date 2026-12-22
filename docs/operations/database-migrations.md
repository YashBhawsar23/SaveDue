# Database Migrations Guide

Migrations are managed by **`node-pg-migrate` (`^9.0.1`)** using versioned SQL files inside `packages/database/migrations/`.

## 1. Commands

| Command                   | Role Used                                             | Purpose                                                                                                                             |
| ------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate`      | `DATABASE_MIGRATION_URL` (`saved_resources_migrator`) | Applies all pending SQL migrations inside an advisory-locked transaction.                                                           |
| `npm run db:status`       | `DATABASE_MIGRATION_URL`                              | Lists applied and pending migrations without modifying the database.                                                                |
| `npm run db:status:test`  | `.env.test` (`saved_resources_test_migrator`)         | Lists applied/pending migrations on the isolated test DB using a single pre-verified client (cross-checks dev env files read-only). |
| `npm run db:migrate:test` | `.env.test` (`saved_resources_test_migrator`)         | Applies pending migrations to the isolated test DB using a single pre-verified client.                                              |
| `npm run db:rollback`     | `DATABASE_MIGRATION_URL`                              | Reverts the **single** most recently applied migration. Requires `--confirm` when `NODE_ENV=production` or host is non-local.       |

## 2. Safety Rules

- **Never** run privileged DDL migrations automatically during `apps/api` startup.
- **Never** use `postgres` admin credentials for migrations or runtime traffic.
- Tracking table `app.pgmigrations` lives inside the `app` schema owned by `saved_resources_migrator`.
- Advisory locking (`noLock: false`) prevents concurrent migration processes from racing.
- Single-transaction execution ensures failing migrations roll back completely and are **not** recorded as applied.
- Prefer **forward-fix migrations** in staging and production instead of rolling back destructive schema changes.

## 3. Authoring New Migrations (Stage 03+)

1. Name files sequentially: `0002_short_description.sql`.
2. Include both `-- Up Migration` and `-- Down Migration` sections.
3. Explicitly grant only needed DML permissions to `saved_resources_app` and `saved_resources_test_app` (never rely on broad default privileges).
4. Current migrations: `0001` (foundation), `0002` (metadata protection), `0003` (auth & RLS `app.user_preferences`), `0004` (Stage 04 RLS `app.resources`).
5. Test `up`, idempotent re-run, failure handling, and `down` against an isolated disposable schema/database (`--target=test` only — never roll back `saved_resources_dev` casually) before committing.
6. Note any SQL statements that cannot execute inside a transaction (e.g., `CREATE INDEX CONCURRENTLY`) and document their separate operational handling.

## Stage 05 organisation

Apply npm run db:migrate and npm run db:migrate:test separately and inspect both status commands. Readiness requires stage-05. Migration 0005 preserves existing resources and adds nullable category_id. Its inverse permanently deletes categories, tag assignments, tags and private notes and restores stage-04 readiness. Back up before any authorised rollback. Test the inverse only in disposable state.
