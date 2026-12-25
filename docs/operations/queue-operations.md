# Queue Operations Guide

This guide covers local operations, role provisioning, execution modes, inspection, retention, shutdown, and recovery for SaveDue's PostgreSQL-backed background job queue (`app.background_jobs`).

## 1. Local Role Provisioning

Worker roles (`saved_resources_worker` and `saved_resources_test_worker`) are provisioned with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT` and distinct passwords:

1. Ensure `WORKER_DB_PASSWORD` and `TEST_WORKER_DB_PASSWORD` are set in `.env.admin` (distinct from all four existing passwords).
2. Ensure `DATABASE_WORKER_URL` is set in `.env.worker` and `DATABASE_TEST_WORKER_URL` is set in `.env.test`.
3. Start isolated PostgreSQL and bootstrap roles idempotently:

```bash
npm run db:local:start
npm run db:bootstrap-roles
npm run db:migrate
npm run db:migrate:test
```

Repeated runs of `npm run db:bootstrap-roles` preserve existing data and re-apply least-privilege grants and RLS policies when `app.background_jobs` exists.

## 2. Worker Configuration

Copy `.env.worker.example` to `.env.worker` (gitignored). Outside production, `apps/worker` loads `.env.worker` **only** — never `.env.admin`, `.env.migrate`, or `.env.test`.

| Variable                       | Default     | Notes                                                                          |
| ------------------------------ | ----------- | ------------------------------------------------------------------------------ |
| `DATABASE_WORKER_URL`          | (required)  | Required for `batch`, `continuous`, `inspect`, `cleanup`; optional in `smoke`. |
| `WORKER_MODE`                  | `smoke`     | `smoke \| batch \| continuous \| inspect \| cleanup`                           |
| `WORKER_CONCURRENCY`           | `1`         | Bounded (`1`–`10`).                                                            |
| `WORKER_BATCH_SIZE`            | `10`        | Bounded (`1`–`100`).                                                           |
| `WORKER_POLL_INTERVAL_MS`      | `2000`      | Initial idle poll interval (`100`–`60000`).                                    |
| `WORKER_MAX_POLL_INTERVAL_MS`  | `30000`     | Max idle backoff (`>= WORKER_POLL_INTERVAL_MS`).                               |
| `WORKER_LEASE_DURATION_MS`     | `30000`     | Lease length (`5000`–`300000`).                                                |
| `WORKER_HEARTBEAT_INTERVAL_MS` | `10000`     | Must be strictly `< WORKER_LEASE_DURATION_MS / 2`.                             |
| `WORKER_HANDLER_TIMEOUT_MS`    | `60000`     | Cooperative abort timeout per job.                                             |
| `WORKER_BATCH_BUDGET_MS`       | `120000`    | Overall batch time budget (`>= WORKER_HANDLER_TIMEOUT_MS`).                    |
| `WORKER_SHUTDOWN_GRACE_MS`     | `10000`     | Cooperative grace window on `SIGINT`/`SIGTERM`.                                |
| `WORKER_RETRY_BASE_DELAY_MS`   | `5000`      | Base exponential retry delay.                                                  |
| `WORKER_RETRY_MAX_DELAY_MS`    | `300000`    | Maximum retry backoff cap.                                                     |
| `WORKER_RETRY_JITTER_RATIO`    | `0.2`       | Bounded jitter (`0`–`0.5`).                                                    |
| `WORKER_RETENTION_MAX_AGE_MS`  | `604800000` | 7 days default retention for terminal rows.                                    |
| `WORKER_CLEANUP_BATCH_SIZE`    | `100`       | Bounded cleanup batch (`1`–`500`).                                             |

## 3. Execution Commands

| Command                  | Behaviour                                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run worker:smoke`   | Verifies worker config (and optional DB readiness if `DATABASE_WORKER_URL` set) without claiming jobs.                                                    |
| `npm run worker:inspect` | Prints read-only aggregate queue stats JSON (`queued`, `due`, `running`, `expiredLeases`, `succeeded`, `deadLetter`, `cancelled`, `oldestDueAgeSeconds`). |
| `npm run worker:batch`   | Reclaims expired leases, claims strictly 1 job per available execution slot up to `WORKER_BATCH_SIZE`, enforces `WORKER_BATCH_BUDGET_MS`, and exits.      |
| `npm run worker:cleanup` | Deletes one bounded batch (`WORKER_CLEANUP_BATCH_SIZE`) of terminal rows older than `WORKER_RETENTION_MAX_AGE_MS`.                                        |
| `npm run worker:run`     | Runs continuously with bounded idle backoff until `SIGINT`/`SIGTERM` or an `unresolved_non_cooperative` failure.                                          |

## 4. Interpreting Queue State & Dead Letters

- **`queued`:** Waiting for `run_at <= now()`. Future-scheduled or retrying jobs stay here.
- **`running`:** Claimed under an active `(lease_token, lease_owner, lease_expires_at)`.
- **`succeeded`:** Completed under valid lease fence.
- **`dead_letter`:** Terminal failure after `max_attempts`, permanent error, `UNSUPPORTED_JOB_TYPE`, or expired final attempt (`LEASE_EXPIRED_MAX_ATTEMPTS`).
- **`cancelled`:** Cancelled while `queued` by owner.

No public retry endpoint or dashboard exists in Stage 08. Future authorised manual retries should enqueue a new job with a fresh `idempotency_key` so audit traceability is preserved.

## 5. Graceful Shutdown and Crash Recovery

- On `SIGINT`/`SIGTERM`, the worker immediately stops claiming new jobs, allows cooperative active handlers up to `WORKER_SHUTDOWN_GRACE_MS` to finish, then aborts remaining cooperative signals.
- Unfinished work past grace is **not** marked succeeded and its lease is **not** released while an uncooperative handler might still commit side effects; the process exits non-zero (`1`) so PostgreSQL lease expiry recovers abandoned work safely.
- Crashed workers (`SIGKILL`, host suspend, network drop) leave `running` rows until `lease_expires_at <= now()`, when the next batch calls `reclaimExpiredLeases()` to requeue (or dead-letter if `attempt_count >= max_attempts`).

## 6. Retention & Cleanup

Run `npm run worker:cleanup` (`node apps/worker/dist/index.js --mode=cleanup`) or call `cleanupTerminalJobs(pool, { olderThanMs, batchSize })` to delete one bounded batch of `succeeded`, `dead_letter`, and `cancelled` rows older than `WORKER_RETENTION_MAX_AGE_MS` (default 7 days, max `500`/batch). It never removes `queued` or `running` rows. Deleting terminal rows releases their `(user_id, idempotency_key)` uniqueness slot.

## 7. Safe Diagnostics

Worker logs emit structured JSON with sanitised event names (`worker.starting`, `worker.leases_reclaimed`, `worker.job_succeeded`, `worker.job_retried`, `worker.job_dead_lettered`, `worker.lease_lost`, `worker.batch_complete`, `worker.stopped`) and bounded fields (`jobId`, `jobType`, `attempt`, `errorCode`, `retryDelayMs`). Never log connection strings, credentials, payloads, private URLs, notes, or raw exception stacks.
