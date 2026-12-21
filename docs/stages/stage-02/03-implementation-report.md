# Stage 02 — Implementation Report

- **Project:** Saved Resources (`saved-resources`, temporary working title)
- **Repository:** `F:\saved-resources`
- **Branch & Base Commit:** `main` at `95c2ac6 Finalize Stage 01 foundation`
- **Status:** Implemented — **Ready for Review with Documented Limitations**

---

## 1. Work Completed

1. **`packages/database` (`@saved-resources/database`):**
   - `src/config.ts`: Zod-validated runtime, migration, and integration-test database configs with finite pool/timeout bounds, URL redaction (`redactDatabaseUrl`), and safe test-database guard (`assertSafeTestDatabaseUrl`).
   - `src/pool.ts`: Bounded `pg.Pool` factory (`max=10`, connect/query/statement/idle timeouts), sanitised idle-client error listener, and idempotent `closeDatabasePool()`.
   - `src/transactions.ts`: `withTransaction(pool, fn)` with `BEGIN`/`COMMIT`/`ROLLBACK`, rollback-error isolation, guaranteed client release, and post-release wrapper guard.
   - `src/health.ts`: Bounded-timeout `checkDatabaseReadiness()` verifying `SELECT 1` and presence of Stage 02 `app.foundation_metadata` marker without exposing internals.
   - `src/migrations.ts`: `node-pg-migrate` (`^9.0.1`) wrapper with `migrationsSchema: "app"`, single-transaction execution, advisory locking (`noLock: false`), `up`, `status`, and controlled `down`.
   - `migrations/0001_foundation_schema.sql`: Infrastructure marker table `app.foundation_metadata` only (zero Stage 03+ domain tables).
2. **Isolated Local PostgreSQL 18.6 & Scripts (`scripts/`):**
   - `scripts/pg-local.mjs`: Manages `.local/pgdata` on `127.0.0.1:55432` with `scram-sha-256` auth and data-page checksums (never touches system service on `5432`, `PATH`, or Windows services).
   - `scripts/db-bootstrap-roles.mjs`: Creates `saved_resources_dev`, `saved_resources_test`, `saved_resources_migrator`, and restricted `saved_resources_app` (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOINHERIT`, DML-only default privileges); locks down `public`.
   - `scripts/db-migrate.mjs`: CLI for `db:migrate`, `db:status`, `db:rollback` (requires `--confirm` for non-local/production rollback).
   - `scripts/dev.mjs`: Updated to build `@saved-resources/shared` and `@saved-resources/database` sequentially once before starting dev services.
3. **Backend API Upgrades (`apps/api`):**
   - Integrated `fastify-type-provider-zod@^7.0.0`, `@fastify/swagger@^9.10.0`, and `@fastify/swagger-ui@^6.1.5`.
   - Preserved `GET /health` liveness (`200`); added DB-aware `GET /ready` (`200 ready` / `503 not_ready`).
   - Exposed `/openapi.json` and `/docs` in dev/test (disabled by default in `production`; configurable via `API_DOCS_ENABLED`).
   - Hardened error handling (`VALIDATION_ERROR` 400, `NOT_FOUND` 404, `SERVICE_UNAVAILABLE` 503, `INTERNAL_SERVER_ERROR` 500) and tightened `toSafeErrorMeta` error-code allowlist (PostgreSQL 5-char SQLSTATE, `ERR_*`, `FST_*`, standard POSIX codes).
   - Coordinated graceful Fastify + `pg.Pool` shutdown and partial-startup cleanup.
   - Kept `apps/web` strictly isolated from DB code (`HAS_DB_URL=False`, `HAS_ZOD=False`, `HAS_PGMIG=False`).
4. **Real PostgreSQL Integration Tests & CI:**
   - Added `vitest.integration.config.ts`, `packages/database/src/database.integration.test.ts` (10 tests), and `apps/api/src/api.integration.test.ts` (2 tests).
   - Updated `.github/workflows/ci.yml` with disposable `postgres:18` service container, bootstrap, migrations, status, and integration test steps (`permissions: contents: read`).
5. **Self-Review Fix Applied:**
   - Caught and fixed `vite build` loading `NODE_ENV=development` from root `.env` (`envDir: repoRoot`), which had inflated the web bundle to `431.94 kB` (`130.91 kB` gzip). Added explicit `define: { "process.env.NODE_ENV": "production" }` for `command === "build"` in `apps/web/vite.config.ts`, bringing the bundle back to `224.59 kB` (`69.63 kB` gzip).
   - Updated advisory-lock concurrency test to assert `node-pg-migrate`'s real `'fail'` lock mode behaviour (`Another migration is already running`).

## 2. Installed Stage 02 Direct Dependencies

- `packages/database`: `pg@^8.23.1`, `@types/pg@^8.23.1`, `node-pg-migrate@^9.0.1`, `zod@^4.6.7`.
- `apps/api`: `@fastify/swagger@^9.10.0`, `@fastify/swagger-ui@^6.1.5`, `fastify-type-provider-zod@^7.0.0`.
- Zero competing ORMs, zero unnecessary dependencies.

## 3. Explicit Exclusions Preserved

No Better Auth, users/sessions/auth routes, resources, categories, tags, notes, reminders, notifications, durable job queue, webpage extraction, AI integration, search, extension, import/export, billing, branding, or production deployment.
