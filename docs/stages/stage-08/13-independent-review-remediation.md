# 13 — Stage 08-R Independent Review Remediation

## 1. Executive Summary

Resolved all five independent-review findings (`FIX-S8R-01` through `FIX-S8R-05`) plus targeted hardening (bounded/cycle-safe/prototype-safe payload validation, revoked unnecessary `app` direct `DELETE` privilege, explicit `--mode=cleanup` retention CLI, and a self-review fix for `UNSUPPORTED_JOB_TYPE` batch handling). All verification gates pass against the final source tree (`27/27` unit files / `230/230` tests, `12/12` full live PG 18.6 integration files / `68/68` tests, `5/5` repeat runs of Stage 08-R suites, `4/4` Playwright E2E specs, `0` npm audit vulnerabilities).

## 2. Original Defects, Root Causes & Implemented Fixes

| ID          | Severity | Root Cause                                                                                              | Fix Implemented                                                                                                                                                                                 |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FIX-S8R-01  | High     | `runWorkerBatch()` prefetched up to `WORKER_BATCH_SIZE` jobs into memory without heartbeats.            | Slot-driven claiming (`batchSize: 1` per free slot), atomic allowance gate, pre-start `verifyClaimedJobFenceForStart()`, post-claim shutdown/budget guards.                                     |
| FIX-S8R-02  | High     | `executeClaimedJob()` could call `completeJobSucceeded()` when a handler resolved after abort.          | Mutually exclusive outcome latch (`decideOnce`), monotonic deadline checks, explicit timeout/shutdown/unresolved outcomes; zero fake success.                                                   |
| FIX-S8R-03  | High     | Batch budget checked mainly between jobs; unresolved non-cooperative handlers kept running.             | Monotonic `batchDeadlineMs` across all phases, per-job deadline = `min(handlerTimeout, remainingBatchBudget)`, stop heartbeats & halt `continuous`, CLI supervisor exits `1`.                   |
| FIX-S8R-04  | High     | Queue SQL used transaction-start `now()` instead of post-lock current wall clock.                       | `date_trunc('milliseconds', clock_timestamp())` everywhere + lock-first `runLockedFencedMutation()` (`FOR UPDATE` / `FOR SHARE` then fresh check) + bounded `statement_timeout`/`lock_timeout`. |
| FIX-S8R-05  | Medium   | `enqueueJob()` omitted original `runAt` / `maxAttempts` from duplicate comparison.                      | Additive migration `0008_background_jobs_idempotency.sql` (`requested_run_at`, `request_schedule_kind`); legacy `NULL` rows fail closed with `JobIdempotencyConflictError`.                     |
| Self-review | High     | `!handler` threw before `workPromise`, leaving `handlerSettled = false` (`unresolved_non_cooperative`). | Set `handlerSettled = true` before throwing `UNSUPPORTED_JOB_TYPE`; added regression test in `engine.test.ts`.                                                                                  |

## 3. Pre-Fix Reproduction Evidence

Executed `scratch/repro-s8r-defects.mjs` against the pre-fix Stage 08 engine (`WORKER_CONCURRENCY=1`, `WORKER_BATCH_SIZE=2`, `WORKER_HANDLER_TIMEOUT_MS=1000`):

- Pre-fix output reported `claimed: 2, succeeded: 2` even though `repro.slow` resolved **after** `signal.aborted === true` (`FIX-S8R-02`) and `repro.second` was prefetched and executed from the in-memory queue (`FIX-S8R-01`).
- Post-fix regression tests (`apps/worker/src/engine.test.ts` and `worker.integration.test.ts`) verify `succeeded: 0, timedOut: 1, retried: 1` for late post-timeout resolution and `maxOutstandingClaims: 1` / `maxConcurrentHandlers: 1` for `concurrency=1`.

## 4. Database Migration & Permission Decisions

- Preserved migrations `0001`–`0007` byte-for-byte.
- Added strictly additive `0008_background_jobs_idempotency.sql`:
  - `requested_run_at timestamptz(3)` and `request_schedule_kind text` (`'immediate' | 'scheduled'`, `NULL` for legacy rows — zero fabricated history).
  - Revoked direct `DELETE` on `app.background_jobs` from `saved_resources_app` / `saved_resources_test_app` (drops `pol_bg_jobs_app_delete`; FK `ON DELETE CASCADE` executes as table owner and cancellation uses `cancelQueuedJob()`).
  - Kept `app.foundation_metadata.stage_version = 'stage-08'`.
- Verified clean-from-zero `0001`–`0008` apply, `down 1`, and reapply on disposable `saved_resources_s8r_clean_test`.
- Verified `npm run db:bootstrap-roles` preserves narrowed `0008` permissions idempotently.

## 5. Additional Hardening (§10)

- **Payload bounds (`packages/shared/src/jobs.ts`):** Max depth `8`, max nodes `256`, max array length `64`, max key length `64`, cycle detection, prototype-key rejection (`__proto__`, `constructor`, `prototype`), no `undefined`/sparse arrays, conservative PostgreSQL `jsonb::text` byte-length check (`<= 4096` B).
- **Retention CLI:** Added `--mode=cleanup` and `npm run worker:cleanup` running one bounded `cleanupTerminalJobs()` batch.
- **Process supervision:** Reusable `engine.ts` never calls `process.exit()`. `apps/worker/src/index.ts` handles fatal exit (`1`) for unresolved non-cooperative work and repeated `SIGINT`/`SIGTERM` (`130`). Honest note: `Promise.race`/`AbortController`/`process.exitCode` cannot halt uncooperative synchronous or non-aborting JS — only cooperative unwinding or OS/process exit stops it.

## 6. Verification & Performance Summary

- `npm ci`: PASS (`0` vulnerabilities)
- `npm run check`: PASS (`27/27` files, `230/230` tests, lint, typecheck, build)
- `npx vitest run --coverage --testTimeout=15000`: PASS (`27/27` files, `230/230` tests; `60.26%` stmts, `57.10%` branch, `63.22%` funcs, `62.08%` lines; `apps/worker/src` rose from `18.24%` to `72.57%`)
- `npm run test:integration` (all 12 live PG 18.6 suites): PASS (`12/12` files, `68/68` tests)
- **5× repeat** (`jobs.integration.test.ts` + `worker.integration.test.ts`): **5/5 PASS (`9/9` tests each)**
- `npm run test:e2e`: PASS (`4/4` Playwright specs; screenshots restored cleanly)
- `npm audit`: PASS (`0` vulnerabilities)
- `git diff --check`: PASS (`0`)
- Clean `0001`–`0008` + `down 1` + `up`: PASS (`stageVersion: "stage-08"`)
- Benchmarks (`100` / `1,000` jobs): Engine batch (`c=2`) `146.2` / `179.2 jobs/sec`, `maxConcurrentHandlers: 2`, `maxOutstandingClaims: 2`, **`duplicateOrStaleInvocations: 0`**, RSS `80.5` / `107.3 MB`, `pgPoolTotalCount: 2`. Raw claim+complete drain: `332.2` / `378.3 jobs/sec` (vs Stage 08 `604.6` / `750.4` — expected cost of lock-first `clock_timestamp()` transactions).

## 7. Remaining Limitations & Readiness

- Remote GitHub Actions CI (`S8-53`) and hosted free-tier scheduling (`S8-44`) remain **NOT VERIFIED** pending review and authorised Git/deployment steps.
- Pre-existing uncommitted private-beta deployment preparation files remain preserved untouched alongside Stage 08 / 08-R.
- **Recommendation:** `READY FOR INDEPENDENT STAGE 08-R REVIEW`
