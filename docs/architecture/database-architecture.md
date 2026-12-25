# Database Architecture

> **Stage 04-R Status:** PostgreSQL `18.6` foundation plus Stage 03 authentication tables (`app.users`, `app.sessions`, `app.accounts`, `app.verifications`, `app.rate_limits`, RLS-protected `app.user_preferences`) are **approved and merged (`2804644`)**. Stage 04 adds `app.resources` (`0004_core_resources.sql`) with `ENABLE` + `FORCE ROW LEVEL SECURITY`, owner-scoped uniqueness (`uq_resources_user_normalised_url`), deterministic keyset index (`ix_resources_user_created_id`), `ON DELETE CASCADE` on `user_id`, and `stage_version = 'stage-04'` (**pending independent review**). No category, tag, note, reminder, notification, job, AI, or subscription tables exist yet.

---

## 1. Selected Stack & Rationale

- **Database:** PostgreSQL **18.6** (local isolated cluster on `127.0.0.1:55432`; CI uses disposable `postgres:18`).
- **Driver:** `pg` (`^8.23.1`) + `@types/pg` (`^8.23.1`). Direct parameterised SQL with explicit typed helpers (see [ADR-0013](../decisions/0013-database-driver-and-migration-strategy.md)).
- **ORM Decision:** No ORM installed in Stage 02 (evaluated Drizzle ORM vs. raw `pg`; raw `pg` avoids pre-1.0 churn and simplifies RLS, grants, `SKIP LOCKED`, and future Better Auth integration).
- **Migrations:** `node-pg-migrate` (`^9.0.1`) with versioned SQL files (`packages/database/migrations/`), tracking table `app.pgmigrations`, single-transaction execution, and PostgreSQL advisory locks (`noLock: false`).

## 2. Workspace Boundaries

```text
packages/shared    <- pure schemas/constants/logging/env (ZERO DB dependencies)
packages/database  <- pg pool, config, transactions, readiness, migrations
apps/api           <- uses @saved-resources/database (runtime role DATABASE_URL)
apps/worker        <- smoke mode only in Stage 02 (reuses package in Stage 08+)
apps/web           <- NEVER imports @saved-resources/database or pg
```

## 3. Connectivity, Pool & Request Lifecycle

```mermaid
flowchart TB
  Start["API start()"] --> Env["loadRootEnv() + loadApiConfig()"]
  Env --> DbCfg["loadDatabaseRuntimeConfig()\n(DATABASE_URL + bounds)"]
  DbCfg --> Pool["createDatabasePool()\n(max=10, connect=5s, query=5s, idle=30s)"]
  Pool --> App["buildApp({ databasePool })\n(/health, /ready, OpenAPI)"]

  ReqHealth["GET /health"] -->|"No DB query"| Liveness["200 { status: ok }"]
  ReqReady["GET /ready"] -->|"Bounded timeout (2s)"| Check["SELECT 1 +\napp.foundation_metadata"]
  Check -->|"OK"| Ready200["200 { status: ready }"]
  Check -->|"Fail / timeout / missing mig"| Ready503["503 { status: not_ready }"]

  Sig["SIGINT / SIGTERM / Startup Error"] --> CloseApp["app.close() (drain HTTP)"]
  CloseApp --> ClosePool["closeDatabasePool(pool) (idempotent)"]
```

## 4. Least-Privilege Role & Database Separation (Updated Stage 02-R)

| Role / Database                                | Purpose                                               | Privileges                                                                                                                                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` (bootstrap only)                    | Runs `npm run db:bootstrap-roles` (`.env.admin`) only | Cluster admin; **never** used by API, worker, tests, or migrations.                                                                                                                                                                                      |
| `saved_resources_migrator`                     | Dev migrations (`.env.migrate`)                       | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`; owns `app` in `saved_resources_dev` only; **denied** `saved_resources_test` and `postgres`.                                                                                           |
| `saved_resources_app`                          | Dev API runtime (`.env`)                              | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`; `SELECT` only on `app.foundation_metadata`; **zero** privileges on `app.pgmigrations`; **no** broad default DML grants; **no** DDL; **denied** `saved_resources_test` and `postgres`. |
| `saved_resources_test_migrator`                | Test migrations (`.env.test`)                         | Isolated migration role for `saved_resources_test` only; **denied** `saved_resources_dev` and `postgres`.                                                                                                                                                |
| `saved_resources_test_app`                     | Integration-test runtime (`.env.test`)                | Isolated runtime role for `saved_resources_test` only; **denied** `saved_resources_dev` and `postgres`.                                                                                                                                                  |
| `saved_resources_dev` / `saved_resources_test` | Separate databases                                    | `PUBLIC` `CONNECT`, `CREATE`, `TEMPORARY`, and `public` schema privileges revoked on both databases.                                                                                                                                                     |

Future migrations in Stage 03+ must issue **explicit** table/sequence `GRANT` statements for runtime roles rather than relying on broad default privileges.

## 5. Schema & Migration Conventions (For Stage 03+)

- **Schema namespace:** Application objects reside in `app` (not `public`).
- **Naming:** `snake_case`, plural table names, singular column names, explicit constraint/index names (`pk_`, `fk_`, `uq_`, `ck_`, `ix_`).
- **Primary keys:** UUIDs or `bigint` identities chosen per entity (UUID/text recommended for user-facing IDs to avoid enumeration).
- **Timestamps:** Always `timestamptz` stored in UTC (`created_at`, `updated_at`).
- **Nullability & constraints:** `NOT NULL` by default; explicit `CHECK` and `UNIQUE` constraints enforcing domain invariants.
- **Referential integrity:** Explicit foreign keys and intentional `ON DELETE` rules (`CASCADE` for owned dependent records, `SET NULL` for optional categories).
- **Migrations:** Numbered SQL files (`0001_...sql`) with `-- Up Migration` and `-- Down Migration`; destructive changes require explicit forward-fix planning or deliberate `--confirm` rollback.
- **Transactions:** Use `withTransaction(pool, fn)` for multi-statement writes; no automatic retries without explicit idempotency.

## 6. Future User Data Isolation (Stage 03+)

When user accounts and resource tables arrive in Stages 03–04:

- Every user-owned row will carry a non-null `user_id` column indexed for tenant-scoped lookups.
- Application queries will filter explicitly by authenticated `user_id`.
- PostgreSQL Row-Level Security (RLS) will be evaluated as defence-in-depth using transaction-local session context (`SET LOCAL app.current_user_id = ...`) inside `withTransaction`, preventing cross-request context leakage across pooled connections. Because `saved_resources_app` already has `NOBYPASSRLS` and does not own tables, RLS policies will apply cleanly to it.

## 7. Pool Sizing & Scaling Triggers

- Stage 02 local defaults: `max=10`, `connectionTimeoutMillis=5000`, `query_timeout=5000`, `statement_timeout=5000`, `idleTimeoutMillis=30000`, `readinessTimeoutMs=2000`.
- Before production launch (Stage 18–19), tune total pool connections across `(API replicas × API_POOL_MAX) + (worker replicas × WORKER_POOL_MAX)` to stay safely below PostgreSQL `max_connections` (adding a connection pooler such as PgBouncer only when measured replica count demands it).

## Stage 05 organisation

Migration 0005 adds categories, tags, resource_tags and personal_notes under forced RLS. Owner/resource and owner/dictionary composite foreign keys prevent cross-account attachments. See [ADR 0016](../decisions/0016-resource-organisation.md) for locking and version rules.

## Stage 08 background jobs

Migration `0007_background_jobs.sql` adds `app.background_jobs` under `ENABLE`/`FORCE ROW LEVEL SECURITY` with composite `(user_id, resource_id)` FK `ON DELETE CASCADE`, `UNIQUE (user_id, idempotency_key)`, partial claim/lease/retention indexes, and dedicated least-privilege worker roles (`saved_resources_worker` / `saved_resources_test_worker`). Zero `SECURITY DEFINER` functions are used. See [ADR-0019](../decisions/0019-postgresql-durable-job-queue.md).
