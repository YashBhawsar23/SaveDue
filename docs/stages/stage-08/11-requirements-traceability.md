# 11 — Requirements Traceability (`S8-01` – `S8-53`)

| ID    | Acceptance Criterion                                                 | Status       | Evidence / Notes                                                                                |
| ----- | -------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| S8-01 | Approved Stage 07 baseline preserved                                 | PASS         | `feature-testing` at `9000965`; all prior suites pass                                           |
| S8-02 | Existing uncommitted deployment assessment documents preserved       | PASS         | `docs/deployment/private-beta/` preserved untouched (plus prior prep files disclosed)           |
| S8-03 | Queue ADR completed                                                  | PASS         | `docs/decisions/0019-postgresql-durable-job-queue.md`                                           |
| S8-04 | Migration `0007` additive and reversible in disposable tests         | PASS         | `jobs.integration.test.ts` verified `down 1` (`stage-07`) & `up` (`stage-08`)                   |
| S8-05 | Migrations `0001`–`0006` unchanged                                   | PASS         | Empty `git diff --stat` on `0001`–`0006`                                                        |
| S8-06 | Readiness marker updated correctly                                   | PASS         | `app.foundation_metadata.stage_version = 'stage-08'`; `health.ts` default updated               |
| S8-07 | Durable queue schema and required indexes implemented                | PASS         | `app.background_jobs` + 5 partial/targeted indexes in `0007_background_jobs.sql`                |
| S8-08 | Valid queue state transitions enforced                               | PASS         | `chk_bg_jobs_state_consistency` + `chk_bg_jobs_attempts_bound`                                  |
| S8-09 | Worker database credentials are explicitly isolated                  | PASS         | `DATABASE_WORKER_URL` / `DATABASE_TEST_WORKER_URL`; zero fallback                               |
| S8-10 | Worker role has no unnecessary privileged capabilities               | PASS         | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`; 12 unrelated tables denied         |
| S8-11 | Existing RLS controls remain enabled and forced                      | PASS         | Stage 03–07 isolation tests pass; `background_jobs` also uses `ENABLE` + `FORCE RLS`            |
| S8-12 | Cross-account job/resource relationships are rejected                | PASS         | Composite FK `(user_id, resource_id)` rejects User A→User B (`23503`)                           |
| S8-13 | Application runtime cannot forge worker lease ownership              | PASS         | Column grants + RLS deny forged `INSERT` (`42501`), `attempt_count` & `succeeded` update        |
| S8-14 | Transactional enqueue is supported                                   | PASS         | `enqueueJob(tx, input)` runs inside caller `withUserTransaction`                                |
| S8-15 | Enqueue rollback leaves no orphaned work                             | PASS         | Verified in `jobs.integration.test.ts`                                                          |
| S8-16 | Concurrent duplicate enqueues are safely deduplicated                | PASS         | `UNIQUE (user_id, idempotency_key)` + `ON CONFLICT DO NOTHING` + conflict error                 |
| S8-17 | Future-scheduled jobs are not executed early                         | PASS         | `run_at <= date_trunc('milliseconds', now())` verified on live PG                               |
| S8-18 | Atomic concurrent claiming verified using real PostgreSQL            | PASS         | `FOR UPDATE SKIP LOCKED`; `40/40` distinct in benchmark & `4/4` in integration test             |
| S8-19 | Active leases cannot be reclaimed prematurely                        | PASS         | Verified `reclaimExpiredLeases` returns `{ requeued: 0, deadLettered: 0 }`                      |
| S8-20 | Heartbeats renew only valid owned leases                             | PASS         | Verified true for owner, false for wrong token/worker/expired lease                             |
| S8-21 | Stale workers cannot mutate newer attempts                           | PASS         | Stale renew/complete/fail all return `false` / `{ updated: false }`                             |
| S8-22 | Expired leases are reclaimable                                       | PASS         | Requeued cleanly on live PG 18.6                                                                |
| S8-23 | Expired final attempts transition safely to terminal state           | PASS         | Moves to `dead_letter` (`LEASE_EXPIRED_MAX_ATTEMPTS`)                                           |
| S8-24 | Retry backoff and attempt bounds are enforced                        | PASS         | Bounded exponential backoff + jitter; `attempt_count <= max_attempts`                           |
| S8-25 | Permanent failures enter terminal state safely                       | PASS         | `PermanentJobError` → `dead_letter` immediately                                                 |
| S8-26 | Dead-letter jobs are operationally visible                           | PASS         | `inspectQueueStats()` & `npm run worker:inspect`                                                |
| S8-27 | Unsupported job types cannot report fake success                     | PASS         | Routed to `dead_letter` with `UNSUPPORTED_JOB_TYPE`                                             |
| S8-28 | Worker smoke compatibility is preserved                              | PASS         | `npm run worker:smoke` & `worker.test.ts` pass (`queueConfigured: true/false`)                  |
| S8-29 | Bounded batch execution is implemented                               | PASS         | `runWorkerBatch()` & `npm run worker:batch`                                                     |
| S8-30 | Continuous local execution is bounded and interruptible              | PASS         | `runWorkerContinuous()` exponential idle backoff + `AbortSignal` verified                       |
| S8-31 | Worker concurrency limits are enforced                               | PASS         | `WORKER_CONCURRENCY` validated `1`–`10` and verified `maxInFlight <= 2`                         |
| S8-32 | Handler timeout and cancellation semantics verified                  | PASS         | Cooperative `AbortSignal` timeout → `HANDLER_TIMEOUT`                                           |
| S8-33 | Graceful shutdown stops new claims                                   | PASS         | Stops claiming on abort; abandons unfinished uncooperative work safely past grace               |
| S8-34 | Worker crash recovery verified with persisted jobs                   | PASS         | Real child-process `SIGKILL` after claim recovered by second worker (`attemptCount: 2`)         |
| S8-35 | Resource deletion safely removes/cancels associated jobs             | PASS         | Composite FK `ON DELETE CASCADE` verified during active running job                             |
| S8-36 | Account deletion safely removes/cancels associated jobs              | PASS         | `user_id` FK `ON DELETE CASCADE` verified during active running job                             |
| S8-37 | In-flight workers cannot recreate deleted work                       | PASS         | `completeJobSucceeded` returns `false` after resource/account delete                            |
| S8-38 | Terminal retention cleanup is bounded and safe                       | PASS         | `cleanupTerminalJobs` deletes aged terminal rows only; worker RLS blocks active delete          |
| S8-39 | Queue inspection is restricted and sanitised                         | PASS         | Worker-role CLI only; aggregate counts only, zero public API                                    |
| S8-40 | Sensitive information excluded from logs                             | PASS         | Structured sanitised event fields & uppercase error codes only                                  |
| S8-41 | Live PostgreSQL queue benchmarks documented                          | PASS         | 100 & 1,000-job benchmarks in `08-performance-and-resource-report.md`                           |
| S8-42 | Worker resource consumption measured                                 | PASS         | `75.9 MB` (100 jobs) / `95.1 MB` (1,000 jobs) RSS                                               |
| S8-43 | Free-tier bounded scheduling architecture documented                 | PASS         | `07-free-tier-scheduled-execution-strategy.md` (Cloudflare Cron + GH Actions evaluated)         |
| S8-44 | Hosted scheduler limitations remain honestly unverified              | PASS         | Marked `NOT VERIFIED`; zero hosted schedulers provisioned                                       |
| S8-45 | No paid infrastructure introduced                                    | PASS         | ₹0 / \$0 (`NFR-COST-001`); zero Redis/external queue packages                                   |
| S8-46 | No future-stage business handlers implemented                        | PASS         | Default production registry is empty; test handlers live strictly in test suites                |
| S8-47 | Existing application functionality and UI preserved                  | PASS         | All 221 unit, 59 prior PG integration, and 4 Playwright E2E tests pass                          |
| S8-48 | Test database identity and cleanup guards remain fail-closed         | PASS         | `loadTestWorkerDatabaseConfig` + `verified-test-db.ts` enforce distinct verified roles          |
| S8-49 | All required local regression gates pass                             | PASS         | See `10-verification-report.md`                                                                 |
| S8-50 | CI configuration supports the new worker tests                       | PASS         | `.github/workflows/ci.yml` bootstraps worker roles + runs tests + CLI smoke/inspect/batch       |
| S8-51 | No known unresolved Critical or High implementation/security defects | PASS         | Self-review completed; all discovered defects fixed and re-verified                             |
| S8-52 | Secure review archive and documentation completed                    | PASS         | 13 Stage 08/08-R docs + ADR-0019 + ops guide + verified `saved-resources-stage-08-r-review.zip` |
| S8-53 | Remote push, pull-request and post-merge CI verified                 | NOT VERIFIED | Pending independent review and authorised commit/push/merge                                     |

## Stage 08-R Remediation Findings (`FIX-S8R-01` – `FIX-S8R-05` & `R01`–`R30`)

| Finding / Group                                 | Criteria Covered           | Status | Evidence                                                                                                                           |
| ----------------------------------------------- | -------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `FIX-S8R-01` (capacity-aware claiming)          | `R01`, `R02`, `R03`        | PASS   | `batchSize: 1` per slot + `verifyClaimedJobFenceForStart()`; `engine.test.ts` + `worker.integration.test.ts`                       |
| `FIX-S8R-02` (timeout/cancellation correctness) | `R04`, `R05`, `R09`        | PASS   | Mutually exclusive outcome latch + monotonic deadlines; `engine.test.ts` (post-timeout resolve, post-grace finish, late rejection) |
| `FIX-S8R-03` (hard batch budgets & supervision) | `R06`, `R07`, `R08`        | PASS   | Monotonic `batchDeadlineMs`, stop heartbeats, continuous halts on unresolved, CLI supervisor exits `1`                             |
| `FIX-S8R-04` (authoritative PG lease fencing)   | `R10`, `R11`, `R12`, `R13` | PASS   | Lock-first `clock_timestamp()` + held-tx & row-lock-contention PG tests in `jobs.integration.test.ts`                              |
| `FIX-S8R-05` (complete enqueue idempotency)     | `R14`, `R15`, `R18`        | PASS   | Migration `0008` (`requested_run_at`, `request_schedule_kind`); legacy `NULL` conflict + clean `0001`–`0008` test                  |
| §10 Hardening (payload, perms, retention, logs) | `R16`, `R17`, `R19`        | PASS   | Bounded/cycle/proto-safe `jobs.ts`, revoked `app` `DELETE` (`0008`), `--mode=cleanup`                                              |
| Verification, benchmarks, scope & archive       | `R20`–`R28`, `R30`         | PASS   | `230/230` unit, `68/68` integration, `5/5` repeat, `4/4` E2E, `0` audit vulns, `0` stale invocations, verified archive             |
| Unauthorised Git/deploy prevented               | `R29`                      | PASS   | Zero commits, pushes, merges, or deployments performed                                                                             |

## Stage 08-R2 Final Lifecycle & Deadline Corrections (`FIX-S8R2-01` – `FIX-S8R2-04` & `R2-01`–`R2-16`)

| Finding / Group                             | Criteria Covered          | Status | Evidence                                                                                                            |
| ------------------------------------------- | ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| `FIX-S8R2-01` (independent lease watchdog)  | `R2-01`, `R2-02`          | PASS   | `scheduleLeaseWatchdog()` aborts even while heartbeat hangs; late `true` never resurrects; `engine.test.ts`         |
| `FIX-S8R2-02` (shared fatal batch state)    | `R2-03`, `R2-04`, `R2-10` | PASS   | `BatchControl` gates claims/pre-start/start; empty claim never cancels active slots; child-process exit `1` test    |
| `FIX-S8R2-03` (monotonic shutdown deadline) | `R2-05`, `R2-06`          | PASS   | First-signal `shutdownDeadlineMs` checked pre-start, settlement, post-heartbeat, pre-write; `engine.test.ts`        |
| `FIX-S8R2-04` (nested DB & cleanup budgets) | `R2-07`, `R2-08`, `R2-09` | PASS   | Bounded `awaitBounded`, finalisation deadline cap, uncertain commit error skips unfenced retries                    |
| Full verification & unchanged baseline      | `R2-11`–`R2-16`           | PASS   | `238/238` unit, `5/5` repeat (`17/17`), `68/68` PG integration, `4/4` E2E, `0` audit vulns, `0001`–`0008` untouched |

## Stage 08-R3 Final Database Deadline & Regression Test Corrections (`FIX-S8R3-01` – `FIX-S8R3-02`)

| Finding / Group                                      | Criteria Covered      | Status | Evidence                                                                                                                               |
| ---------------------------------------------------- | --------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `FIX-S8R3-01` (complete DB deadline enforcement)     | Deadlines & commits   | PASS   | Removed `250 ms` floors; `withDeadlineTransaction()` + `awaitDbWithinDeadline()`; post-fix `84 ms` (`66 ms` timeout, `0` fake success) |
| `FIX-S8R3-02` (TS-source child-process supervisor)   | Supervisor regression | PASS   | `apps/worker/src/supervisor.ts` + `node --import tsx` test capturing stdout/stderr & 4 events; passed clean checkout w/o `dist/`       |
| Full Stage 08-R3 verification & unchanged invariants | Regressions & scope   | PASS   | `248/248` unit, `5/5` repeat (`27/27`), `69/69` PG integration, `4/4` E2E, benchmark green, `0` audit vulns, `0001`–`0008` untouched   |
