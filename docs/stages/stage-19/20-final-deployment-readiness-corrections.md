# Stage 19-R2 — Final Targeted Deployment Readiness Corrections

## 1. Classification

**`READY FOR FINAL STAGE 19 APPROVAL`**

_(All six Stage 19-R2 findings are resolved and verified locally. No commit, push, merge, cloud resource provisioning, deployment, or Stage 20 work has been performed. Gate C live cloud checks remain `NOT VERIFIED`.)_

## 2. Corrections by Finding

### `FIX-S19R2-01` — GitHub deployment approval workflow (HIGH)

- **Root cause:** `.github/workflows/deploy-approval.yml` compared check display name `r.name` against job ID `context.job` (causing self-rejection) and accepted unrelated GitHub Actions checks as CI evidence.
- **Implementation:** Extracted pure, unit-tested CI gate logic into [`scripts/verify-deploy-ci.mjs`](../../../scripts/verify-deploy-ci.mjs) (`scripts/verify-deploy-ci.test.ts`), updated [`.github/workflows/deploy-approval.yml`](../../../.github/workflows/deploy-approval.yml) to use minimum permissions (`contents: read`, `actions: read`), verify `workflow_dispatch` on `refs/heads/main`, verify `origin/main` ancestry, paginate `listWorkflowRunsForRepo` and `listJobsForWorkflowRun`, strictly require `.github/workflows/ci.yml` on `main` for the exact commit SHA, pick the latest rerun `(run_number, run_attempt)`, and require every job completed `success`/`skipped`.
- **Regression evidence:** `scripts/verify-deploy-ci.test.ts` (`3/3`, repeated `5/5` consecutive times) covers valid run + self-run ignored, failed/pending/cancelled CI, failed rerun superseding older success, successful rerun superseding older failure, unrelated workflows, wrong SHA, non-`main` branch, and untrusted trigger event/ref.
- **Cloud limitation:** GitHub Free private repos do not enforce Environment required reviewers; actual GitHub-hosted execution remains `NOT VERIFIED` until Gate C.

### `FIX-S19R2-02` — End-to-end worker deadline coordination (HIGH)

- **Root cause:** The worker's `43s` batch budget started _after_ DB init and two `10s` pre-batch operations, exceeding the nominal `12s` startup/shutdown reserve. `SIGTERM` escalated to `SIGKILL` after only `2s` despite `5s` graceful shutdown.
- **Implementation:** Added `WORKER_DEADLINE_AT_MS` to [`apps/worker/src/config.ts`](../../../apps/worker/src/config.ts) and pure monotonic helpers in [`apps/worker/src/deadline-budget.ts`](../../../apps/worker/src/deadline-budget.ts). `worker-dispatch.ts` computes `startupAndShutdownReserveMs = min(7s, max(1s, 15% of timeoutMs))` (`55s` → `7s` reserve, `48s` shared deadline), passes `WORKER_DEADLINE_AT_MS`, and aligns `SIGTERM` → `SIGKILL` escalation to `shutdownGraceMs + 1s` (`6s`). [`apps/worker/src/index.ts`](../../../apps/worker/src/index.ts) converts `WORKER_DEADLINE_AT_MS` to a monotonic deadline immediately, bounds DB init/readiness, reconciliation (`<= 8s`), and reminder discovery (`<= 8s`), computes `effectiveBatchBudgetMs` from actual remaining time, and emits explicit `worker.batch_complete` (`status: "budget_exhausted"`) without claiming when `< WORKER_MIN_CLAIM_BUDGET_MS`.
- **Regression evidence:** `apps/worker/src/stage19r.test.ts` (`4/4`) + `apps/api/src/stage19.test.ts` (`8/8`, incl. real non-cooperative child `SIGTERM` → `SIGKILL` escalation), passed `5/5` consecutive runs.
- **Cloud limitation:** Live Linux cgroup timing under Render Free CPU throttling (`0.1` CPU) remains `NOT VERIFIED` until Gate C.

### `FIX-S19R2-03` — Cloudflare scheduler validation (HIGH)

- **Root cause:** HTTP `200` responses containing HTML, `{}`, or `{"status":"failed"}` were accepted as successful dispatches; redirects and oversized bodies were not blocked; `0,30 * * * *` fallback was not wired in `SCHEDULE_MODE_MAP`.
- **Implementation:** Hardened [`infra/cloudflare-scheduler/src/index.mjs`](../../../infra/cloudflare-scheduler/src/index.mjs) with `redirect: "manual"` (rejects `3xx` without forwarding Bearer secrets), `FETCH_TIMEOUT_MS = 120_000`, streaming `MAX_RESPONSE_BYTES = 16_384`, strict `application/json` content-type check, strict `validateSuccessResponseBody()` (`status`, `mode`, `durationMs`, `jobs`, `batchStatus`/`cleanupComplete`, non-contradictory status), and functional `0,30 * * * *` cost-saving fallback schedule.
- **Regression evidence:** `infra/cloudflare-scheduler/scheduler.test.mjs` (`9/9`, passed `5/5` consecutive runs) covers HTML, `{}`, `{"status":"failed"}`, mode mismatch, contradictory `completed` status, oversized body, `302` redirect rejection, fetch timeout, `0,30` fallback, `409`, `429` bounded retry, `504` single retry, `401` zero retry, and secret non-leakage.
- **Cloud limitation:** Live Cloudflare Workers Cron deployment remains `NOT VERIFIED` until Gate C.

### `FIX-S19R2-04` — Reliable worker outcome reporting (MEDIUM)

- **Root cause:** Parent dispatch resolved on OS `exit` before stdout/stderr pipes finished draining, human-readable `LOG_LEVEL` could suppress completion summaries, and missing summaries on exit `0` were classified as `"completed"`.
- **Implementation:** Separated `exit` from stream `close` in [`apps/api/src/worker-dispatch.ts`](../../../apps/api/src/worker-dispatch.ts) (bounded `1.5s` drain wait). Added `alwaysEmitEvents` support to [`apps/worker/src/logger.ts`](../../../apps/worker/src/logger.ts) and wired `ALWAYS_EMIT_CONTROL_EVENTS` in `apps/worker/src/index.ts` so required summaries always emit regardless of `LOG_LEVEL`. Tracked `cleanupComplete`, `discoveryFailed`, and `retried > 0` (`completed_with_failures`), and returned HTTP **`502 unverified_outcome`** when exit `0` lacks required completion data.
- **Regression evidence:** `apps/api/src/stage19.test.ts` (real late-flushing child -> `200 completed` w/ `workerRssMb: 55.2`; silent exit-0 child -> `502 unverified_outcome`; retries + discovery error -> degraded) and `apps/worker/src/stage19r.test.ts` (`LOG_LEVEL=silent` still emits control events), passed `5/5` consecutive runs.

### `FIX-S19R2-05` — Safe production backup and recovery (MEDIUM)

- **Root cause:** Fresh-install script (`01-provision-managed-pg-roles.sql`) precreated schema `app`, contradicting full-ACL restoration into a clean destination.
- **Implementation:** Marked [`01-provision-managed-pg-roles.sql`](../../deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql) **FRESH INSTALL ONLY**, added [`01-prepare-restore-roles.sql`](../../deployment/private-beta/remediation/sql/01-prepare-restore-roles.sql) (leaves schema `app` intentionally absent), added guarded CLI [`scripts/db-prod-backup.mjs`](../../../scripts/db-prod-backup.mjs) (`--confirm-production-backup` / `--confirm-production-restore`, `sslmode=verify-full`, refuses repo-path output, refuses overwriting existing files or DBs containing schema `app`, deletes temp plaintext dumps in `finally`), and updated [`scripts/db-backup-verify.mjs`](../../../scripts/db-backup-verify.mjs) to invoke `executeEncryptedBackup()` and `executeEncryptedRestore()` directly. Updated [`12-backup-recovery-and-rollback.md`](12-backup-recovery-and-rollback.md).
- **Verification:** `node scripts/db-backup-verify.mjs` — **PASS** (`235,349 B` plain / `235,400 B` encrypted, `wrongKeyRejected: true`, `tamperRejected: true`, **`overwriteRefused: true`**, `wrongOwners: 0`, `publicSecurityDefinerExecuteCount: 0`, `15` `FORCE RLS`, `9/9` Stage 18 indexes, `unset: 0`, `alice: 1`, `bob: 1`, `owner: 2`, strict cleanup clean).
- **Cloud limitation:** Live Neon `neondb_owner` encrypted backup/restore drill remains `NOT VERIFIED` until Gate C.

### `FIX-S19R2-06` — Accurate memory verification (MEDIUM)

- **Root cause:** Previous benchmark measured `parseHtmlIsolated` outside the worker execution path with only 4 tree samples.
- **Implementation:** Upgraded [`scripts/measure-prod-memory.mjs`](../../../scripts/measure-prod-memory.mjs) to run a real extraction worker child (`createExtractionHandler` + `parseHtmlIsolated` + controlled fixture `fetchFn` keeping production SSRF intact) in Phase 1 and `POST /internal/worker/dispatch` (`resource.enrich` + reminders + local-outbox email) in Phase 2 alongside concurrent authenticated API traffic, sampled continuously every ~`100 ms` with a persistent process-tree sampler. Reports directly measured RSS, sampled lower bound, and estimated headroom separately.
- **Verification (`test-mode laboratory simulation`, Windows `v26.15.1`):** `7` tree samples, peak API **`124.67 MB`**, extraction worker peak self **`91.63 MB`** (`extractionOk: true`), dispatch worker self **`80.55 MB`** (`4/4` jobs, `aiSucceeded: 2`, `emailSent: 1`, `outbox: 1`), sampled Phase 2 combined lower bound **`204.37 MB`**, est. sequential worst-case **`216.30 MB`** (`~295.70 MB` margin to `512 MB`), `status5xx: 0`, `droppedLogLines: 0`.
- **Cloud limitation:** Real Linux `512 MB` cgroup RSS on Render Free remains **`NOT VERIFIED`** until Gate C.

## 3. Documentation & Consistency Updates

- Updated [`18-known-issues-and-stage-20-handover.md`](18-known-issues-and-stage-20-handover.md) so Stage 17.1 **owner administration** and **unattended Cloudflare scheduling** are explicitly listed as **mandatory** Gate C/Stage 20 items (never optional).
- Updated [`07-worker-and-scheduling.md`](07-worker-and-scheduling.md), [`10-cicd-and-release-workflow.md`](10-cicd-and-release-workflow.md), [`12-backup-recovery-and-rollback.md`](12-backup-recovery-and-rollback.md), and [`13-performance-and-resource-model.md`](13-performance-and-resource-model.md).
- Extended `scripts/review-archive.mjs` with `--stage 19-r2`.

## 4. Final Verification Gate Results

| Gate                                                             | Result   | Evidence                                                                                                                                                                                       |
| ---------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean `npm ci`                                                   | **PASS** | `406` packages, `0` vulnerabilities                                                                                                                                                            |
| 5× consecutive timing-sensitive tests                            | **PASS** | `5/5` runs × `24/24` tests = **`120/120` PASS** (`verify-deploy-ci.test.ts`, `scheduler.test.mjs`, `stage19r.test.ts`, `stage19.test.ts`)                                                      |
| `npm run check` (`format`, `lint`, `typecheck`, `test`, `build`) | **PASS** | `0` lint warnings/errors, 5 workspaces typechecked, **`62/62` files / `435/435` unit tests**, `0` Vite warnings (`index-Bi7wjl8z.js`: `349.55 kB` raw / `104.12 kB` gzip)                      |
| `npm audit --audit-level=low`                                    | **PASS** | **`0` vulnerabilities**                                                                                                                                                                        |
| Production bundle leak scan                                      | **PASS** | `30` chunks, **`0` leaks** (`OwnerDashboardPage-DL8LhoZd.js` & `LegalPages-DsynfyNU.js` isolated)                                                                                              |
| `node scripts/verify-migration-history.mjs`                      | **PASS** | All `8/8` checks (`0001`–`0018`)                                                                                                                                                               |
| `node scripts/db-backup-verify.mjs`                              | **PASS** | `235,349 B` plain / `235,400 B` encrypted, `wrongKeyRejected: true`, `tamperRejected: true`, `overwriteRefused: true`, `wrongOwners: 0`, `15` `FORCE RLS`, `9/9` Stage 18 indexes              |
| `node scripts/measure-prod-memory.mjs`                           | **PASS** | `test-mode laboratory simulation` (`win32`, `v26.15.1`): `7` tree samples, peak API `124.67 MB`, extraction `91.63 MB`, dispatch `80.55 MB`, Phase 2 lower bound `204.37 MB`, est. `216.30 MB` |
| `npm run test:integration`                                       | **PASS** | **`23/23` files, `126/126` tests** (`249.77s`)                                                                                                                                                 |
| `npx playwright test` (full clean Chromium)                      | **PASS** | **`14/14` tests** (`4.6m`)                                                                                                                                                                     |
| Migrations & lockfile integrity                                  | **PASS** | `git diff --stat packages/database/migrations/ package-lock.json` empty                                                                                                                        |
| Review archive (`--stage 19-r2`)                                 | **PASS** | `F:\saved-resources-stage-19-r2-review.zip` built & verified (`contentHitCount: 0`); previous `stage-19` & `stage-19-r` archives preserved                                                     |

## 5. Final Pre-Commit Corrections (`FIX-01`, `FIX-02`, `FIX-03`)

_(Applied after independent review of Stage 19-R2; no new dependencies, migrations, UI changes, commits, pushes, merges, or deployments.)_

### `FIX-01` — Deployment approval verification

- [`scripts/verify-deploy-ci.mjs`](../../../scripts/verify-deploy-ci.mjs): Exported `REQUIRED_CI_JOB_NAME = "Format, Lint, Typecheck, Unit, PostgreSQL Integration & Build"` and explicitly required at least one matching job with `status === "completed"` and `conclusion === "success"`, rejecting skipped, missing, or non-successful duplicates even when the overall workflow concludes `success`.
- [`.github/workflows/deploy-approval.yml`](../../../.github/workflows/deploy-approval.yml): Removed `environment: production` so the workflow does not depend on paid GitHub Environment features (unavailable on private GitHub Free repos), while preserving manual `workflow_dispatch` on `refs/heads/main`, `origin/main` ancestry verification, exact `DEPLOY_SHA` CI check, and Render `autoDeploy: false`. Logs `result.requiredJobName`.
- [`scripts/verify-deploy-ci.test.ts`](../../../scripts/verify-deploy-ci.test.ts): Added regression tests rejecting a skipped required job, a missing required job, and mixed success+skipped duplicates (`4/4` tests PASS).

### `FIX-02` — Worker outcome and deadline correctness

- [`apps/api/src/worker-dispatch.ts`](../../../apps/api/src/worker-dispatch.ts):
  - Replaced zero-defaulting summary parsing with strict integer/boolean validation (`isStrictNonNegInt`) across `worker.batch_complete` (10 required counters + optional boolean `hasUnresolvedWork`) and `worker.cleanup_complete` (4 required counters). Rejects missing, malformed, duplicate, mixed-mode, and mathematically contradictory summaries (`accounted !== claimed`, `timedOut > retried + deadLettered`, `skippedStaleBeforeStart > leaseLost`, `completed` with abandoned/unresolved work, `unresolvedNonCooperative > 0` with `hasUnresolvedWork: false`) with HTTP **`502 unverified_outcome`**.
  - Added `jobsLeaseLost`, `jobsSkippedStale`, `leaseLost`, `skippedStaleBeforeStart`, and `reconcileFailed` tracking; handles `worker.auto_enrichment_reconciled` (`failed > 0`, `aborted === true`, or malformed payload → degraded `completed_with_failures`).
  - Requires valid completion summaries matching the requested mode (`batch` vs `cleanup`).
  - Reconciled `WorkerTimingHierarchy` and [`07-worker-and-scheduling.md`](07-worker-and-scheduling.md): `55,000 ms` soft dispatch deadline (`SIGTERM`), `7,000 ms` reserve (`5,000 ms` grace + `1,500 ms` bounded pool close + `500 ms` exit buffer), `6,000 ms` `SIGTERM` → `SIGKILL` escalation (`t = 61,000 ms`), `1,500 ms` output drain grace, and **`62,500 ms` reconciled `hardDeadlineMs`** (comfortably inside the scheduler's `120,000 ms` timeout). Preserves child-lifetime overlap protection (`409 terminating`).
- [`apps/worker/src/index.ts`](../../../apps/worker/src/index.ts): Capped `closePoolBounded` at `1,500 ms` whenever `WORKER_DEADLINE_AT_MS` is active so graceful shutdown + pool close fits strictly within the `7,000 ms` reserve.
- [`infra/cloudflare-scheduler/src/index.mjs`](../../../infra/cloudflare-scheduler/src/index.mjs): Added strict checks for `leaseLost`, `skippedStaleBeforeStart`, `reconcileFailed`, `discoveryFailed`, `cleanupComplete`, `summaryValid`, mode exclusivity (`batchStatus === null` in cleanup mode, `cleanupComplete === false` in batch mode), counter consistency, and `contradictory_degraded_status` (`completed_with_failures` without any failure flag).
- Tests: [`apps/api/src/stage19.test.ts`](../../../apps/api/src/stage19.test.ts) (`8/8` PASS) and [`infra/cloudflare-scheduler/scheduler.test.mjs`](../../../infra/cloudflare-scheduler/scheduler.test.mjs) (`9/9` PASS).

### `FIX-03` — Backup and restore connection safety

- [`scripts/db-prod-backup.mjs`](../../../scripts/db-prod-backup.mjs):
  - Enforced explicit role username, database name, no URL fragments, no ambiguous query params or `ssl`, and strict environment-appropriate database targets (`--allow-local-drill` restricted to loopback port `55432` and `/^sr_backup_(?:src|dst)_[0-9a-f]{6,16}$/`; production requires `sslmode=verify-full`, non-loopback host, and non-system/local database).
  - Connected `pg.Client` with explicit `{ host, port, user, password, database, ssl }` parameters (no `connectionString`).
  - Added `buildSanitizedPgSubprocessEnv()` allowlist stripping ALL inherited `PG*` variables (`PGHOSTADDR`, `PGSERVICE`, `PGSERVICEFILE`, `PGOPTIONS`, `PGPASSFILE`, etc.) before invoking `pg_dump` / `pg_restore` with explicit flags and `PGSSLMODE=verify-full` (production) / `disable` (local drill).
  - Verified both `current_database()` and `current_user` plus effective privileges (`rolsuper || rolbypassrls`, `USAGE` + `SELECT` on all `app` tables for backup; `rolsuper || rolbypassrls`, `CREATE` on DB, and absent schema `app` for restore).
  - Wrapped verification, dump/restore, and encryption/decryption in a single `try/finally` so temp directories and plaintext files are always cleaned up even when connection verification fails.
- Tests: [`scripts/db-prod-backup.test.ts`](../../../scripts/db-prod-backup.test.ts) (`4/4` PASS).

### Final Pre-Commit Verification Results

| Gate                                                             | Result   | Evidence                                                                                                                                                                 |
| ---------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Focused regression tests (`5` files)                             | **PASS** | **`5/5` files, `29/29` tests** (`verify-deploy-ci.test.ts`, `db-prod-backup.test.ts`, `scheduler.test.mjs`, `stage19r.test.ts`, `stage19.test.ts`)                       |
| `npm run check` (`format`, `lint`, `typecheck`, `test`, `build`) | **PASS** | `0` lint warnings/errors, 5 workspaces typechecked, **`63/63` files / `440/440` unit tests**, `0` Vite warnings (`index-Bi7wjl8z.js`: `349.55 kB` / `104.12 kB` gz)      |
| `npm audit --audit-level=low`                                    | **PASS** | **`0` vulnerabilities**                                                                                                                                                  |
| `node scripts/db-backup-verify.mjs`                              | **PASS** | `235,347 B` plain / `235,398 B` encrypted, `wrongKeyRejected: true`, `tamperRejected: true`, `overwriteRefused: true`, `wrongOwners: 0`, `15` `FORCE RLS`, `9/9` indexes |
| `npm run test:integration`                                       | **PASS** | **`23/23` files, `126/126` tests** (`263.15s`)                                                                                                                           |
| `npx playwright test` (full clean Chromium)                      | **PASS** | **`14/14` tests** (`4.3m`)                                                                                                                                               |
| Migrations & lockfile integrity                                  | **PASS** | `git diff --stat packages/database/migrations/ package-lock.json` empty                                                                                                  |
