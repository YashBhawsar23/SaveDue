# 15 — Final Database Deadline and Regression Test Verification (Stage 08-R3)

## 1. Objective & Scope

Resolved the two remaining independent-review findings from Stage 08-R2 (`FIX-S8R3-01` and `FIX-S8R3-02`) without redesigning the queue, altering migrations `0001`–`0008`, adding dependencies, or touching unrelated API/auth callers or pre-existing private-beta deployment preparation work.

## 2. `FIX-S8R3-01` — Complete Database Deadline Enforcement

### Root Cause

- `apps/worker/src/engine.ts` (`boundedDbTimeout()`) and `packages/database/src/jobs-repo.ts` (`normalizeBoundedTimeoutMs()`) previously floored small remaining budgets up to `250 ms`.
- `withTransaction()` awaited `pool.connect()` before establishing server-side timeouts, did not share a single monotonic budget across sequential statements, and left queue mutations directly awaited inside the worker.

### Changes Implemented

- **`packages/database/src/jobs-repo.ts`:**
  - Removed the `250 ms` floor; added `DeadlineOptions` (`deadlineMs`, `timeoutMs`, `nowMs`), `QueueOperationDeadlineError` (`QUEUE_DEADLINE_EXCEEDED`), and `QueueCommitOutcomeUncertainError` (`QUEUE_COMMIT_UNCERTAIN`).
  - Added queue-specific `withDeadlineTransaction()` (leaving `withTransaction()` untouched for API/auth callers):
    - Refuses to call `pool.connect()` when the monotonic deadline is already expired.
    - Bounds `pool.connect()` with a cleared timer and releases any late-arriving client **exactly once** with **zero SQL executed**.
    - Recalculates remaining monotonic time and refreshes `SET LOCAL statement_timeout` & `lock_timeout` (`Math.max(1, Math.min(30_000, rem))`, never `250 ms`) before every statement and before `COMMIT`.
    - Bounds `BEGIN`, `SET LOCAL`, SQL execution, `COMMIT`, and `ROLLBACK` cleanup with JS monotonic timers; on busy-socket SQL timeout, destroys the client (`release(true)`) and skips sending `ROLLBACK` over the busy socket.
    - Handles `COMMIT` truthfully: returns the committed result if `COMMIT` succeeds (even if ACK arrives slightly after `deadlineMs`), and destroys the client + throws `QueueCommitOutcomeUncertainError` if `COMMIT` fails or times out.
  - Updated `reclaimExpiredLeases`, `claimJobs`, `verifyClaimedJobFenceForStart`, `renewJobLease`, `completeJobSucceeded`, `failJobAttempt`, and `cleanupTerminalJobs` to use `withDeadlineTransaction()` with propagated deadlines.
- **`apps/worker/src/engine.ts`:**
  - Replaced `boundedDbTimeout()` with `computeDeadlineMs()` (no `250 ms` floor) and propagated absolute `deadlineMs` + `nowMs` into every queue repository call.
  - Wrapped directly awaited queue DB operations (`reclaimExpiredLeases`, `claimJobs`, `verifyClaimedJobFenceForStart`, `renewJobLease`, `completeJobSucceeded`, `failJobAttempt`) with `awaitDbWithinDeadline()` so hung/slow DB calls cannot exceed the budget or let continuous mode continue silently.
  - When a DB wait exceeds its monotonic deadline, triggers `batchControl.triggerFatal("db_operation_deadline_exceeded")`, sets `hasUnresolvedWork = true`, stops new claims, and halts `continuous` mode without issuing unfenced retries.
  - Handles `QueueCommitOutcomeUncertainError` and `QueueOperationDeadlineError` explicitly (`uncertainCommit`, `deadlineExceeded` log fields) with zero unfenced retries.

### Pre-Fix vs Post-Fix Reproduction (`50 ms` batch + `20 ms` finalisation + `120 ms` simulated `completeJobSucceeded`)

- **Pre-fix:** `{"elapsedMs":136,"allowedMs":70,"status":"budget_exhausted","succeeded":1}`
- **Post-fix:** `{"elapsedMs":84,"allowedMs":70,"observedTimeoutMs":66,"status":"unresolved_failure","hasUnresolvedWork":true,"succeeded":0}`

### New Regression Tests

- `packages/database/src/jobs-deadline.test.ts` (7 tests): expired deadline skips `pool.connect()`, late `pool.connect()` releases once with zero SQL, `<250 ms` timeout not inflated and shared across sequential statements, pre-commit expiry rolls back cleanly, hanging SQL destroys client without sending `ROLLBACK`, late `COMMIT` ACK returns truthful result, `COMMIT` error/hang throws `QueueCommitOutcomeUncertainError` and destroys client.
- `packages/database/src/jobs.integration.test.ts` (+1 real PG 18.6 test): short `80 ms` lock deadline under held row lock fails cleanly in `<240 ms` with `55P03`/`57014`/`QUEUE_DEADLINE_EXCEEDED` while leaving job uncorrupted (`running`).
- `apps/worker/src/engine.test.ts` (+3 tests): `<250 ms` DB timeout not inflated + elapsed finalisation deadline halts continuous mode; hanging `claimJobs`/`verifyClaimedJobFenceForStart` halts continuous mode without invoking handlers; late commit ACK returns truthful success and `QueueCommitOutcomeUncertainError` triggers zero unfenced retries.

## 3. `FIX-S8R3-02` — Real TypeScript-Source Child-Process Supervisor Test

### Root Cause

The previous child-process test in `apps/worker/src/engine.test.ts` imported `apps/worker/dist/...`, suppressed stdout/stderr (`stdio: "ignore"`), manually called `process.exit(1)`, and asserted only `exitCode === 1` — allowing a missing `dist/` import error (`ERR_MODULE_NOT_FOUND`) to pass falsely.

### Changes Implemented

- Extracted the shared production batch/continuous supervisor into **`apps/worker/src/supervisor.ts`** (`superviseWorkerRun`), emitting explicit `worker.supervisor_started` and `worker.unresolved_execution_exit` structured JSON events, and wired `apps/worker/src/index.ts` to call it.
- Replaced the old child-process test in `apps/worker/src/engine.test.ts` to:
  - Execute current TypeScript source directly via `node --import tsx` (zero dependency on `apps/worker/dist/`).
  - Invoke the real `superviseWorkerRun()` production path.
  - Capture both `stdout` and `stderr`, reject import/syntax/module-resolution/startup errors (`ERR_MODULE_NOT_FOUND`, `SyntaxError`, `ReferenceError`, `TypeError`, `Cannot find`).
  - Require explicit structured JSON event evidence: `worker.supervisor_started`, `test.handler_started`, `worker.unresolved_execution`, and `worker.unresolved_execution_exit`, alongside `exitCode === 1` and `timedOut === false`.
  - Enforce a bounded `10s` child kill timer (and `15s` Vitest timeout).

### Clean Disposable Checkout Verification

Copied the repository into an isolated temporary directory excluding `dist/`, `node_modules/`, `.git/`, `.local/`, and `.env*` (junctioning `node_modules` only), verified `apps/worker/dist` did not exist (`WORKER_DIST_EXISTS=False`), ran `npm run build:database && npx vitest run --project worker apps/worker/src/engine.test.ts`:

- Result: **`20/20` passed** (`FIX-S8R3-02` child-process supervisor passed in `1365 ms`), `WORKER_DIST_EXISTS_AFTER=False`.
- Disposable directory removed (`CLEANUP_DONE_EXISTS=False`).

## 4. Verification Summary & Remaining Limits

- `npm run check`: **PASS** (`28/28` unit files, `248/248` tests, `0` lint/format/typecheck errors, `5` workspaces built).
- `5/5` consecutive repeats of `jobs-deadline.test.ts` + `engine.test.ts`: **PASS** (`27/27` each run).
- Coverage (`npx vitest run --coverage --testTimeout=15000`): **PASS** (`61.13%` stmts, `57.15%` branch, `64.42%` funcs, `62.87%` lines).
- Live PG 18.6 integration (`npm run test:integration`): **PASS** (`12/12` files, `69/69` tests).
- Benchmark (`scripts/benchmark-queue.mjs`): **PASS** (`100` jobs: `159.7 jobs/sec`, `0` duplicate/stale; `1,000` jobs: `187.3 jobs/sec`, `0` duplicate/stale).
- Playwright E2E + `axe-core` (`npm run test:e2e`): **PASS** (`4/4` tests).
- `npm audit`: `found 0 vulnerabilities`.
- Migrations `0001`–`0008`: byte-for-byte unchanged (`git diff --stat packages/database/migrations/` empty).
- Local PG stopped (`running: false`); zero commits, pushes, merges, or deployments performed.
- **Note on Node.js runtime:** As documented in Stage 08-R2, `awaitDbWithinDeadline` bounds the worker's wait and triggers fatal supervision, but Node.js cannot forcibly cancel an in-flight TCP socket promise owned by `pg` without destroying the client/process (which `withDeadlineTransaction` does on SQL timeout and `superviseWorkerRun` does via `process.exit(1)` on unresolved work).
