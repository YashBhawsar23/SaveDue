# 14 — Stage 08-R2 Final Worker Lifecycle and Deadline Safety Corrections

## 1. Summary

Resolved all four remaining worker lifecycle and deadline safety defects (`FIX-S8R2-01` through `FIX-S8R2-04`) strictly within [engine.ts](../../../apps/worker/src/engine.ts) and [engine.test.ts](../../../apps/worker/src/engine.test.ts), plus corrected [development-roadmap.md](../../product/development-roadmap.md) and extended [review-archive.mjs](../../../scripts/review-archive.mjs) for `--stage 08-r2`. Migrations `0001`–`0008`, dependencies, credentials, API/frontend code, and private-beta deployment preparation work remain untouched.

## 2. Confirmed Defects, Pre-Fix Reproductions & Fixes

| ID            | Severity | Pre-Fix Reproduction (`scratch/repro-s8r2-defects.mjs`)                                                                                           | Root Cause                                                                                        | Implemented Fix                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIX-S8R2-01` | High     | `{"isLeaseLost":true,"signalAborted":false,"elapsedMs":98}` (60 ms lease, hung heartbeat).                                                        | No independent lease-expiry timer outside heartbeat callbacks.                                    | Added `scheduleLeaseWatchdog()` firing directly at `localLeaseDeadlineMs` (reschedules on early timer, re-armed only after timely authoritative `renewJobLease() === true`, never resurrects expired lease, cleared on exit).                                                                                                                                             |
| `FIX-S8R2-02` | High     | `{"started":["t.second"],"status":"unresolved_non_cooperative","unresolved":1,"succeeded":1}`.                                                    | `stopClaiming` was not shared as a fatal cancellation gate checked after claims/pre-start checks. | Added shared `BatchControl` separating ordinary empty-queue stop (`noMoreClaims`) from unrecoverable fatal stop (`fatalUnresolved` + `fatalSignal`). Rechecked before/after claim, before/after pre-start fence check, and before handler/completion. Fatal status cannot be overwritten.                                                                                 |
| `FIX-S8R2-03` | High     | `{"succeededCalled":true,"status":"aborted","succeeded":1}` (clock jumped `0` → `100` ms with `50` ms grace).                                     | Shutdown grace relied on timer callback setting `shutdownGraceExpired`.                           | Captured absolute monotonic `shutdownDeadlineMs` on the first shutdown signal (repeated signals never extend it); checked before handler start, inside timer callback, on handler settlement, after pending heartbeat await, and immediately before terminal DB writes.                                                                                                   |
| `FIX-S8R2-04` | Medium   | Terminal mutation timeout used `localLeaseDeadlineMs - nowMs()` rather than remaining batch/cleanup budget; hung heartbeats lacked bounded await. | Missing nested end-to-end budget across DB ops and pending heartbeat await.                       | Nested monotonic deadlines: `batchDeadlineMs`, `shutdownDeadlineMs`, `localLeaseDeadlineMs`, and `finalisationAllowanceMs` (`min(1000, WORKER_SHUTDOWN_GRACE_MS)`). Bounded `awaitBounded()` skips pending heartbeat wait after lease loss/unresolved. Uncertain commit errors log `worker.complete_uncertain` / `worker.fail_record_uncertain` without unfenced retries. |

## 3. Revised Deadlines & Cancellation Policy

- **Normal execution budget:** `batchDeadlineMs = startedAt + WORKER_BATCH_BUDGET_MS` (bounds `reclaimExpiredLeases`, `claimJobs`, `verifyClaimedJobFenceForStart`, and active handlers).
- **Shutdown grace allowance:** `shutdownDeadlineMs = firstSignalAt + WORKER_SHUTDOWN_GRACE_MS` (never extended by repeated signals).
- **Finalisation allowance:** `effectiveFinalDeadlineMs = min(localLeaseDeadlineMs, batchDeadlineMs + finalisationAllowanceMs, shutdownDeadlineMs + finalisationAllowanceMs)`. When `<= 0`, no doomed terminal mutation is initiated; the job recovers via authoritative PostgreSQL lease expiration.
- **Committed vs uncertain transactions:** If a fenced transaction commits and returns `true`, the committed result is recorded truthfully. If it throws (uncertain commit), no unfenced fallback mutation is attempted.
- **Note on JS cancellation:** `Promise.race`, `AbortController`, and `process.exitCode` cannot halt arbitrary uncooperative JS; the CLI supervisor (`apps/worker/src/index.ts`) forces exit code `1` after bounded pool cleanup when `hasUnresolvedWork` is true.

## 4. Regression Verification & Benchmark Results

- **5× consecutive repeat** of `apps/worker/src/engine.test.ts` (17 tests incl. watchdog, fatal claim/pre-start gates, empty-claim non-cancellation, monotonic shutdown grace, delayed heartbeat crossing grace, finalisation budget cap, uncertain commit error, and real child-process unresolved supervisor exit `1`): **5/5 PASS (`17/17` each, `EXIT 0`)**.
- `npm run check`: **PASS** (`27/27` files, `238/238` unit tests, `0` lint/type errors, `5` workspaces built).
- `npx vitest run --coverage --testTimeout=15000`: **PASS** (`27/27` files, `238/238` tests; `All files`: `60.76%` stmts, `57.47%` branch, `63.84%` funcs, `62.57%` lines).
- Worker CLI modes (`smoke`, `inspect`, `batch`): **ALL EXIT `0`**.
- `npm run test:integration` (all 12 live PG 18.6 suites): **PASS** (`12/12` files, `68/68` tests).
- `npm run test:e2e`: **PASS** (`4/4` Playwright specs; screenshots restored).
- `npm audit`: **PASS** (`0` vulnerabilities).
- `git diff --check` & `git diff --cached --check`: **PASS** (`0`).
- **Benchmark (`scripts/benchmark-queue.mjs`, live PG 18.6):**
  - `100` jobs: engine batch `149.7 jobs/sec` (`334 ms`, `maxConcurrent: 2`, `maxOutstanding: 2`, `duplicateOrStale: 0`), raw drain `323.2 jobs/sec`, RSS `79.9 MB`, `pgPoolTotalCount: 2`.
  - `1,000` jobs: engine batch `198.0 jobs/sec` (`505 ms`, `maxConcurrent: 2`, `maxOutstanding: 2`, `duplicateOrStale: 0`), raw drain `331.5 jobs/sec`, RSS `115.5 MB`, `pgPoolTotalCount: 2`.

## 5. Remaining Limitations

- Remote GitHub Actions CI (`S8-53`) and hosted free-tier scheduling (`S8-44`) remain **NOT VERIFIED**.
- `0001`–`0008` migrations and dependencies were unchanged, so `npm ci` and clean-from-zero migration drills were not needlessly repeated.
