# Stage 02 — Implementation Plan

1. **Shared Contracts & Logging Hardening (`packages/shared`):**
   - Add `readyResponseSchema`, `notReadyResponseSchema`, and `errorResponseSchema`.
   - Tighten `toSafeErrorMeta` error-code allowlist (PostgreSQL 5-char SQLSTATE, `ERR_*`, `FST_*`, standard POSIX codes only).
2. **Database Workspace (`packages/database`):**
   - Zod-validated config (`DATABASE_URL`, `DATABASE_MIGRATION_URL`, `DATABASE_TEST_URL`, pool/timeout bounds), URL redaction, and safe test-database URL guard.
   - Bounded `pg.Pool` factory with safe idle-client error listener and graceful closure.
   - `withTransaction(pool, fn)` with commit/rollback, client release, safe rollback error handling, and post-release usage guard.
   - `checkDatabaseReadiness(pool, options)` verifying connectivity and required Stage 02 foundational migration state with bounded timeout.
   - `node-pg-migrate` wrapper (`app` schema tracking table, advisory lock enabled, deterministic SQL migrations).
   - Initial infrastructure migration `0001_foundation_schema.sql` (`app` schema metadata marker only — zero Stage 03+ domain tables).
3. **Isolated Local PostgreSQL & Scripts (`scripts/`):**
   - `scripts/pg-local.mjs`: `start`, `stop`, `status`, `reset` targeting `.local/pgdata` on `127.0.0.1:55432` with `scram-sha-256`.
   - `scripts/db-bootstrap-roles.mjs`: Creates `saved_resources_dev`, `saved_resources_test`, `saved_resources_migrator`, and restricted `saved_resources_app`.
   - `scripts/db-migrate.mjs`: CLI for `db:migrate`, `db:status`, `db:rollback` (safe confirmation required for non-dev/test rollback).
4. **Backend API Upgrades (`apps/api`):**
   - Integrate `fastify-type-provider-zod`, `@fastify/swagger`, and `@fastify/swagger-ui` (`/openapi.json`, configurable `/docs`).
   - Preserve `GET /health` liveness; add `GET /ready` DB-aware readiness (`200` / `503`).
   - Harden validation/error handlers with stable machine-readable codes and sanitised logs.
   - Coordinate graceful API shutdown with `pg.Pool` closure and partial-startup cleanup.
   - Build ordering: `build:shared` → `build:database` → consumers (including `scripts/dev.mjs`).
5. **Testing & CI:**
   - Unit tests for `packages/database`, `packages/shared`, `apps/api`.
   - Real PostgreSQL integration suite (`vitest.integration.config.ts`) covering config, connectivity, invalid creds, timeouts, pool reuse/cleanup, transactions, migrations (fresh, status, idempotent, failure recovery, concurrency, rollback), actual restricted runtime-role permission enforcement, and API readiness (`200` / `503` / recovery / sanitised errors).
   - Update `.github/workflows/ci.yml` with disposable `postgres:18` service container.
6. **Documentation, Self-Review & Handover:**
   - ADRs `0013`–`0014`, database architecture, ops guides, updated threat model, testing strategy, roadmap, Stage 02 governance reports (`01`–`06`), and verified `F:\saved-resources-stage-02-review.zip`.
