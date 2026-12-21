# Stage 02-R2 — Final Targeted Database Foundation Remediation and Verification

- **Date:** 2026-12-21
- **Repository:** `F:\saved-resources`
- **Branch & Base Commit:** `feature-testing` (base commit `95c2ac6 Finalize Stage 01 foundation`; `main` untouched; all Stage 02, 02-R, and 02-R2 changes remain uncommitted pending authorisation)
- **Runtimes:** Node.js `v26.15.1` (`Lithium` LTS) · npm `11.21.3` · PostgreSQL **`18.6`** (isolated cluster `.local/pgdata` on `127.0.0.1:55432`; system PostgreSQL service on `5432` untouched)

---

## 1. Original Defects and Root Causes

| Defect                                                                               | Affected Files                                                                                    | Root Cause                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FIX-R2-01** Readiness single-flight probe released early                           | `packages/database/src/health.ts`                                                                 | Previous `checkDatabaseReadiness()` removed the active probe from `inFlightProbes` in `Promise.race(...).finally(...)` when the caller timeout fired, even while the underlying `pool.connect()`, SQL, or cleanup was still pending. Four sequential timed-out calls produced four overlapping pending acquisitions instead of one.                                                                                                                              |
| **FIX-R2-02** Destructive reset failed open on ambiguous status                      | `scripts/pg-local.mjs`                                                                            | Previous `isRunning()` treated every non-zero `pg_ctl status` exit code as confirmed stopped (conflating exit code `3` stopped with exit code `4` invalid/inaccessible directory, unexpected exit codes, signals, and subprocess errors). It also did not verify project-managed cluster ownership markers before deletion.                                                                                                                                      |
| **FIX-R2-03** Missing live cluster & standalone test migration identity verification | `scripts/db-bootstrap-roles.mjs`, `scripts/db-migrate.mjs`, `packages/database/src/migrations.ts` | `db-bootstrap-roles.mjs` validated only URL host/port/database name (loopback + port alone does not prove cluster ownership; it did not verify actual `data_directory`, `inet_server_port()`, `rolsuper`, or connected role on each connection). Standalone `db:migrate:test` did not cross-check dev env files read-only, reject dev/admin roles, verify actual connected identity before execution, or reuse the verified `dbClient` inside `node-pg-migrate`. |

---

## 2. Exact Implementation Changes and Affected Files

### FIX-R2-01 — True Single-Flight Readiness Probe Lifetime

- [`packages/database/src/health.ts`](../../../packages/database/src/health.ts):
  - Introduced `ActiveProbe` (`{ work, expired, deadline }`) and `waitForProbeWithTimeout()` to decouple caller response deadlines from underlying probe lifetime.
  - Kept the probe registered in `inFlightProbes` until `runProbe()` (acquisition, SQL, rollback, and client release/destroy) fully settles; `probeWork.finally()` marks `expired = true` and deletes the entry **only** when `probeMap.get(requiredStageVersion) === activeProbe`.
  - Prevented replacement probes and extra `pool.connect()` calls while an active or cleaning-up probe exists for the same `(pool, requiredStageVersion)`.
  - Preserved zero-SQL release when delayed acquisition finishes after deadline, `BEGIN READ ONLY` + server-side `SET LOCAL statement_timeout`, `57014` handling, safe rollback, `release(true)` on uncertain state, non-rejecting `probeWork`, and `awaitPendingReadinessChecks()` shutdown draining.
- [`packages/database/src/database.test.ts`](../../../packages/database/src/database.test.ts): Added deterministic unit tests covering 4 sequential timed-out requests keeping `connect` count at `1`, concurrent burst while cleaning up, zero post-timeout SQL, exact-once release, recovery after settle, delayed acquisition rejection + recovery, timeout during active query (`SELECT 1`) rolling back without querying `app.foundation_metadata`, concurrent callers before timeout, and `57014` handling.
- [`packages/database/src/database.integration.test.ts`](../../../packages/database/src/database.integration.test.ts): Added live PostgreSQL test verifying repeated readiness timeouts on a saturated single-connection pool do not accumulate overlapping acquisitions and recover cleanly once released.

### FIX-R2-02 — Fail-Closed Local Cluster Status and Reset Safeguards

- [`scripts/pg-local.mjs`](../../../scripts/pg-local.mjs):
  - Exported `PROJECT_PG_CONF_MARKER` (`# Saved Resources isolated local dev cluster settings`).
  - Added and exported `classifyPgCtlStatus(result)`: strictly maps exit `0 -> "running"`, exit `3 -> "stopped"`, exit `4 -> "invalid_dir"`, and any other exit code, signal, or subprocess error to `"unknown"`.
  - Added and exported `verifyClusterOwnership(dataDir, { expectedPort })`: requires valid numeric `PG_VERSION`, `postgresql.conf` containing `PROJECT_PG_CONF_MARKER`, `listen_addresses = '127.0.0.1'`, and exact configured `port = <expectedPort>`.
  - Updated `performGuardedReset()` to keep genuinely missing targets safe/idempotent, verify ownership, fail closed on `invalid_dir`/`unknown`, require post-stop status strictly `"stopped"`, and revalidate path canonicalisation/symlink/junction checks and ownership immediately before `fs.rmSync()`.
  - Updated `start`, `stop`, and `status` (`0` running, `1` stopped, `2` invalid/unknown) to use `getClusterStatus()`.

### FIX-R2-03 — Pre-Mutation Cluster & Test Migration Identity Verification

- [`scripts/db-bootstrap-roles.mjs`](../../../scripts/db-bootstrap-roles.mjs):
  - Added and exported `verifyAdminClusterIdentity()` performing read-only verification of `current_database()`, `current_user`, `inet_server_port()`, `r.rolsuper`, and canonical `current_setting('data_directory', true)` matching `.local/pgdata` (case-insensitive on Windows).
  - Kept CI bypass strictly gated behind `CI=true && ALLOW_CI_DB_BOOTSTRAP=true && NODE_ENV !== "production"`; explicitly rejects CI override when `NODE_ENV=production`.
  - Exported `runBootstrap()` and invoked `verifyAdminClusterIdentity()` **before any mutation** on the initial `postgres` connection **and** on every subsequent per-database (`saved_resources_dev`, `saved_resources_test`) admin connection.
- [`packages/database/src/migrations.ts`](../../../packages/database/src/migrations.ts):
  - Added optional `dbClient?: ClientBase` to `MigrationOptions`; `buildRunnerOptions()` and `getMigrationStatus()` reuse the caller-supplied pre-verified client directly without closing it.
- [`scripts/db-migrate.mjs`](../../../scripts/db-migrate.mjs):
  - Added and exported `resolveMigrationTarget()` and `runMigrateCommand()`.
  - For `--target=test`, loads only `.env.test`, cross-checks `.env`, `.env.migrate`, and `.env.admin` read-only via `readScopedEnvFile()` without injecting privileged credentials into `process.env`, forbids dev/admin roles (`postgres`, `saved_resources_migrator`, `saved_resources_app`), validates `DATABASE_TEST_URL` targets the same effective DB with a distinct role, runs `verifyConnectedDatabaseIdentity(..., { requireRestricted: true })`, and passes that exact verified `dbClient` directly into `node-pg-migrate`.
- [`scripts/safety.test.ts`](../../../scripts/safety.test.ts): Added unit regression coverage for all `FIX-R2-02` and `FIX-R2-03` branches (including confirming zero mutation queries execute when bootstrap preflight fails).

---

## 3. Before-and-After Reproduction Results

| Scenario                                                                            | Before Stage 02-R2                                       | After Stage 02-R2                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4 sequential timed-out `/ready` probes during delayed acquisition                   | 4 overlapping pending `pool.connect()` calls             | **`1`** acquisition (`pool.connect()` called once across all 4 timeouts + concurrent burst), zero SQL after expiry, exact-once release, clean recovery (unit test + live saturated-pool PG `18.6` test) |
| `pg_ctl status` exit `4`, unexpected exit code, signal, or spawn error during reset | Treated as `"stopped"` (fail-open)                       | Classified `"invalid_dir"` or `"unknown"`; reset aborts before any deletion; target and neighbours preserved                                                                                            |
| Arbitrary directory named `pgdata` without project marker                           | Not checked for `PG_VERSION`/`postgresql.conf` ownership | Rejected by `verifyClusterOwnership()`; untouched                                                                                                                                                       |
| `db:bootstrap-roles` pointed at unexpected cluster on loopback port `55432`         | Accepted based on URL only                               | Rejected before any DDL/role mutation via `data_directory`, `inet_server_port()`, `current_database()`, `current_user`, and `rolsuper` checks                                                           |
| Live `db:bootstrap-roles` preflight against isolated `.local/pgdata`                | Not verified                                             | `ADMIN_PREFLIGHT_VERIFIED: {"database":"postgres","role":"postgres","serverPort":55432,"dataDirMatched":true}`                                                                                          |
| Standalone `db:status:test` / `db:migrate:test`                                     | Separate connection, no pre-mutation identity check      | Pre-verified single `dbClient` passed directly into `node-pg-migrate`; returned `applied: ["0001_foundation_schema","0002_protect_foundation_metadata"], pending: []`                                   |

---

## 4. Test Counts (Mocked Unit vs Live PostgreSQL 18.6)

### Mocked / Process-Level Unit Tests (`npm run test` — `vitest run`)

| Workspace / File                         | Tests           | Notes                                                                                           |
| ---------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `packages/database/src/database.test.ts` | `16`            | Config redaction, `FIX-R2-01` single-flight & timeout edge cases, `FIX-04` rollback/destruction |
| `scripts/safety.test.ts`                 | `13`            | `FIX-R2-02` fail-closed reset & ownership, `FIX-R2-03` bootstrap & test migration preflight     |
| `scripts/dev.test.ts`                    | `12`            | Launcher lifecycle + real nested Windows process-tree shutdown (incl. SIGTERM-resistant)        |
| `apps/api/src/api.test.ts`               | `11`            | `/health`, `/ready`, sanitised errors, 6-secret Pino stream capture, OpenAPI                    |
| `packages/shared/src/index.test.ts`      | `9`             | Env loading, validation, safe error metadata                                                    |
| `apps/worker/src/worker.test.ts`         | `4`             | Worker smoke lifecycle & AbortSignal                                                            |
| `apps/web/src/App.test.tsx`              | `3`             | Application shell rendering                                                                     |
| **Total Unit**                           | **`68` / `68`** | **7 test files passed** (duration `6.97s`)                                                      |

### Live PostgreSQL `18.6` Integration Tests (`npm run test:integration`)

| File                                                 | Tests           | Notes                                                                                                                                                |
| ---------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/src/database.integration.test.ts` | `12`            | `FIX-01` metadata/DDL `42501`, `FIX-02` identity guards, migrations/advisory lock, `FIX-R2-01` live saturated-pool single-flight check, transactions |
| `apps/api/src/api.integration.test.ts`               | `3`             | Live `/health`, `/ready` (`200`/`503`), graceful shutdown                                                                                            |
| **Total Integration**                                | **`15` / `15`** | **2 test files passed** (duration `6.58s`)                                                                                                           |

---

## 5. Actual Command Execution Results

| Command                                     | Exit Code | Key Output                                                                                                                                                                         |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --version`                            | `0`       | `v26.15.1`                                                                                                                                                                         |
| `npm --version`                             | `0`       | `11.21.3`                                                                                                                                                                          |
| `npm run format`                            | `0`       | Formatted 5 modified files (`health.ts`, `db-bootstrap-roles.mjs`, `db-migrate.mjs`, `pg-local.mjs`, `safety.test.ts`)                                                             |
| `npm ci`                                    | `0`       | Added `364` packages, audited `376`, `0` vulnerabilities (informational npm 11 `install-scripts` notice for `esbuild@0.28.2`)                                                      |
| `npm run check`                             | `0`       | `format:check`, `lint`, `typecheck` (5 workspaces), `test` (`7/7`, `68/68`), `build` (5 workspaces; `apps/web` JS `224.59 kB` / `69.63 kB` gzip)                                   |
| `npm run test:coverage`                     | `0`       | `7/7` files, `68/68` tests; All files `72.93%` Stmts / `68.93%` Branch / `65.85%` Funcs / `73.72%` Lines (`health.ts` `89.47%`, `transactions.ts` `94.44%`, `app.ts` `95.45%`)     |
| `npm audit`                                 | `0`       | `found 0 vulnerabilities`                                                                                                                                                          |
| `npm run db:local:start`                    | `0`       | Started isolated PostgreSQL `18.6` on `127.0.0.1:55432`                                                                                                                            |
| Read-only admin preflight check             | `0`       | `ADMIN_PREFLIGHT_VERIFIED: {"database":"postgres","role":"postgres","serverPort":55432,"dataDirMatched":true}`                                                                     |
| `npm run db:status`                         | `0`       | `applied: ["0001_foundation_schema","0002_protect_foundation_metadata"]`, `pending: []`                                                                                            |
| `npm run db:status:test`                    | `0`       | `applied: ["0001_foundation_schema","0002_protect_foundation_metadata"]`, `pending: []`                                                                                            |
| `npm run test:integration`                  | `0`       | `2/2` files, `15/15` tests on real PostgreSQL `18.6`                                                                                                                               |
| Cross-env denial & dev effective privileges | `0`       | `DENIED_test_app->dev=42501`, `DENIED_test_mig->dev=42501`, `DENIED_dev_app->test=42501`, `DENIED_dev_mig->test=42501`; `pgmig_*=false`, `meta_sel=true`, `meta_ins/upd/del=false` |
| `node scripts/pg-local.mjs reset`           | `1`       | Refused destructive reset without `--confirm` (exit `1`, no changes)                                                                                                               |
| Live API runtime-only smoke                 | `0`       | `API_HEALTH=200`, `API_READY=200`, `API_OPENAPI=200`                                                                                                                               |
| `npm run db:local:stop`                     | `0`       | Stopped isolated PostgreSQL cleanly                                                                                                                                                |

---

## 6. Security and Reliability Assessment

- **Readiness reliability:** True single-in-flight lifetime prevents overlapping `pool.connect()` exhaustion under repeated timeouts while keeping HTTP responses bounded and shutdown drainable.
- **Destructive operation safety:** `pg-local.mjs reset` fails closed on missing `--confirm`, ambiguous `pg_ctl status`, missing/invalid cluster ownership markers, symlinks/junctions, and failed post-stop confirmation. Never executed against the real `.local/pgdata` cluster.
- **Privileged operation isolation:** `db-bootstrap-roles.mjs` verifies actual server `data_directory`, `inet_server_port()`, `current_database()`, `current_user`, and `rolsuper` before any mutation on every admin connection; CI bypass is blocked when `NODE_ENV=production`. Standalone `db:migrate:test` verifies target separation read-only and reuses the single verified `dbClient` inside `node-pg-migrate`.
- **Metadata & cross-environment isolation:** Unchanged and re-verified live on PostgreSQL `18.6` (`42501` on all prohibited cross-env connections and metadata writes).

---

## 7. Preservation of Existing Data and Migration History

- `saved_resources_dev` and `saved_resources_test` retain applied migrations **`0001_foundation_schema`** and **`0002_protect_foundation_metadata`** with `pending: []`.
- Existing `.local/pgdata` cluster (PostgreSQL `18.6`, `127.0.0.1:55432`) was **not** reset, reinitialised, or deleted; credentials were **not** regenerated; system PostgreSQL service on port `5432` was **not** touched.
- `0001_foundation_schema.sql` and `0002_protect_foundation_metadata.sql` were preserved untouched.

---

## 8. Stage Discipline Confirmation

Stage 03 was **not** started. Zero authentication, user, session, resource CRUD, category/tag/note, AI, queue, reminder, notification, search, extension, billing, branding, or deployment features were added.

---

## 9. Remaining Limitations and Unverified Requirements

- **Remote GitHub Actions CI (`S2-CI-001` / `S2-KI-01`):** Updated workflow has not yet executed remotely (no push authorised).
- **Live POSIX process-tree test (`S2-KI-03`):** Executed on Windows only; pending confirmation on `ubuntu-latest` CI.
- **Unit-only coverage report (`S2-KI-02`):** `test:coverage` measures unit tests only (`migrations.ts` and `pool.ts` show `0%` in unit V8 report because they are exercised by `npm run test:integration` against live PostgreSQL `18.6`).
- **Deferred:** Automated `axe-core` audit (Stage 06), security contact email in `SECURITY.md` (pre-Stage 20), npm 11 `allowScripts` notice for `esbuild@0.28.2`, prior `F:\link-vault` observation.

---

## 10. Git Branch and Working-Tree Status

- **Branch:** `feature-testing` (base commit `95c2ac6`; `main` untouched)
- **Ignored secret/local files verified via `git check-ignore`:** `.env`, `.env.admin`, `.env.migrate`, `.env.test`, `.local/pgdata`
- **Working tree:** Uncommitted Stage 02, 02-R, and 02-R2 changes only; no commit, merge, or push performed.

---

## 11. Final Stage-Readiness Recommendation

**READY FOR FINAL STAGE 02 APPROVAL** (with remote CI execution and Linux live POSIX test explicitly pending authorised push to `feature-testing`).

Review archive: `F:\saved-resources-stage-02-r2-review.zip` (checksum, size, and file count reported in the handover summary).
