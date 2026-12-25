# 05 — Worker Lifecycle and Concurrency

## 1. Execution Modes (`apps/worker`)

- **`smoke` (default):** Preserves Stage 01 bounded startup verification for `npm run dev`. Optionally verifies worker DB identity & `stage-08` readiness if `DATABASE_WORKER_URL` is configured.
- **`batch`:** Uses **capacity-aware slot claiming** (`batchSize: 1` per available execution slot; never prefetches waiting jobs into memory), verifies the lease authoritatively via `verifyClaimedJobFenceForStart()` before starting each handler, enforces monotonic `WORKER_BATCH_BUDGET_MS` across reclaim/claim/check/execution/finalisation, and exits.
- **`continuous`:** Loops `runWorkerBatch()` locally with bounded exponential idle backoff until `SIGINT`/`SIGTERM` **or** an `unresolved_non_cooperative` failure (which immediately stops further claims).
- **`inspect`:** Runs read-only aggregate `inspectQueueStats()` and logs counts without exposing private user data.
- **`cleanup`:** Runs one bounded `cleanupTerminalJobs()` sweep using `WORKER_RETENTION_MAX_AGE_MS` and `WORKER_CLEANUP_BATCH_SIZE`.

## 2. Process Supervision, Watchdog & Cancellation Semantics (Stage 08-R2 / 08-R3)

- **Independent lease-expiry watchdog:** Fires directly at `localLeaseDeadlineMs` even while a heartbeat RPC hangs; re-armed only after a timely authoritative renewal (`renewJobLease() === true`).
- **Shared fatal batch state (`BatchControl`):** Distinguishes ordinary empty-queue stop (`noMoreClaims`) from unrecoverable `unresolved_non_cooperative` failure (`fatalUnresolved` + `fatalSignal`), preventing any slot from starting new work after a fatal outcome.
- **Absolute monotonic shutdown deadline:** Captured on the first `SIGINT`/`SIGTERM` (never extended by repeated signals) and validated at every settlement and terminal DB write boundary.
- **Complete monotonic DB deadline enforcement (`FIX-S8R3-01`):** Queue operations propagate an absolute `deadlineMs` (no `250 ms` floor) through `withDeadlineTransaction()` (bounded `pool.connect()`, late client released once with zero SQL, per-statement `SET LOCAL statement_timeout`/`lock_timeout` refresh, bounded `BEGIN`/`COMMIT`/`ROLLBACK` cleanup, truthful late-commit ACK handling, client destruction + `QueueCommitOutcomeUncertainError` on uncertain commit). The engine wraps queue DB calls with `awaitDbWithinDeadline()` and enters fatal supervision (`hasUnresolvedWork = true`, halting `continuous` mode without unfenced retries) if a DB wait exceeds its deadline.
- Reusable `engine.ts` **never** calls `process.exit()`. `apps/worker/src/supervisor.ts` (`superviseWorkerRun`, invoked by `apps/worker/src/index.ts`) emits `worker.supervisor_started` and fatal `worker.unresolved_execution_exit`, closes the DB pool with a bounded timeout, and exits **`1`** (repeated `SIGINT`/`SIGTERM` exits `130`).
- **Honest Node.js runtime distinction:** `Promise.race`, `AbortController`, and `process.exitCode` cannot halt arbitrary non-cooperative async or synchronous event-loop-blocking JS. Only cooperative `AbortSignal` unwinding or process termination (`process.exit` / OS signal) ends such work.

## 2. Concurrency & Timeout Hierarchy

Validated by `validateQueueTimingPolicy()` at startup:

- `WORKER_HEARTBEAT_INTERVAL_MS < WORKER_LEASE_DURATION_MS / 2` (default `10s < 15s` for `30s` lease).
- `WORKER_MAX_POLL_INTERVAL_MS >= WORKER_POLL_INTERVAL_MS` (default `30s >= 2s`).
- `WORKER_BATCH_BUDGET_MS >= WORKER_HANDLER_TIMEOUT_MS` (default `120s >= 60s`).
- `WORKER_CONCURRENCY` bounded `1`–`10` (default `1`).
- `WORKER_BATCH_SIZE` bounded `1`–`100` (default `10`).

## 3. Graceful Shutdown & Non-Cooperative Hard Stop

1. `SIGINT`/`SIGTERM` aborts the worker's root `AbortSignal` and immediately stops claiming new jobs.
2. Active handlers receive a cooperative grace window (`WORKER_SHUTDOWN_GRACE_MS`) to finish cleanly.
3. If a handler finishes cleanly within grace, its real outcome (`succeeded` or retry/`dead_letter`) is recorded under its valid lease fence.
4. If grace expires before an uncooperative handler finishes, the engine aborts `jobController.signal`, **refuses** to mark success or release the lease while side effects might still commit, clears all timers, closes the DB pool, and exits non-zero (`1`). PostgreSQL lease expiration then safely recovers the job.
5. `Promise.race` is never used to claim that uncooperative work has stopped.
