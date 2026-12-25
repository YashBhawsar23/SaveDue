# 06 — Retry, Idempotency and Crash Recovery

## 1. Idempotency Semantics

- Immutable semantic enqueue identity (migration `0008`): `(user_id, job_type, resource_id, canonical payload, effective maxAttempts, requestScheduleKind, requestedRunAt)`.
- Omitted `runAt` records `('immediate', NULL)`; explicit `runAt` records `('scheduled', truncated ms)` — retrying a job mutates `run_at` only and never breaks idempotency deduplication.
- Legacy pre-`0008` rows (`request_schedule_kind IS NULL`) fail closed with `JobIdempotencyConflictError`.
- `boundedJobPayloadSchema` and `canonicalizeJobPayload()` enforce max depth (`8`), max nodes (`256`), max array length (`64`), max key length (`64`), cycle rejection, prototype-key rejection (`__proto__`, `constructor`, `prototype`), no `undefined`/sparse arrays, and conservative PostgreSQL `jsonb::text` byte-size estimation (`<= 4096` B).
- **Authoritative fencing (`FIX-S8R-04`):** `claimJobs()`, `reclaimExpiredLeases()`, `verifyLeaseOwnershipTx()`, `verifyClaimedJobFenceForStart()`, `renewJobLease()`, `completeJobSucceeded()`, and `failJobAttempt()` use `date_trunc('milliseconds', clock_timestamp())` (never transaction-start `now()`). Fenced mutations lock the target row first (`FOR SHARE` / `FOR UPDATE`) and evaluate lease expiry strictly **after** lock acquisition with bounded `statement_timeout` and `lock_timeout`.
- **Conservative local monotonic lease tracking:** `localLeaseDeadlineMs` is anchored **before** each claim/heartbeat RPC starts; a late heartbeat response arriving after local expiry never resurrects ownership.
- **Future handler contract:** Execute domain writes inside a transaction calling `verifyLeaseOwnershipTx(tx, fence)` first (consistent lock order: job row lock before resource row mutations, short transaction duration). Fencing cannot undo irreversible external side effects — future extraction, AI, and email handlers must implement external/domain idempotency or reconciliation.

## 2. Retry Backoff & Dead-Letter Policy

- **Transient failures** (`TransientJobError`, `AbortError` timeout, unclassified unexpected errors) return to `queued` with `run_at = now() + computeRetryDelayMs(attemptCount, policy)` using bounded exponential backoff + jitter (default `5s` base, `300s` cap, `0.2` jitter).
- **Permanent failures** (`PermanentJobError`), **unknown job types** (`UNSUPPORTED_JOB_TYPE`), and **exhausted attempts** (`attempt_count >= max_attempts`) transition terminally to `dead_letter` with a sanitised uppercase `last_error_code`.
- No raw exception messages, stacks, URLs, or payloads are stored in `last_error_code`.
- No public retry endpoint exists; future manual retries should enqueue fresh jobs with new idempotency keys for traceability.

## 3. Lease Fencing & Crash Recovery

- Every `claimJobs()` updates `lease_token = gen_random_uuid()`, `lease_owner = workerId`, `lease_expires_at = now() + leaseDuration`, `attempt_count += 1` inside a short committed transaction.
- `renewJobLease()`, `completeJobSucceeded()`, and `failJobAttempt()` ALL fence on `id = $1 AND status = 'running' AND lease_token = $2 AND lease_owner = $3 AND lease_expires_at > now()`.
- If a heartbeat detects ownership loss (or local clock passes `leaseDurationMs` without successful renewal), the handler's `AbortSignal` aborts immediately.
- Expired running leases are recovered by `reclaimExpiredLeases()` using `FOR UPDATE SKIP LOCKED`:
  - Remaining attempts → `queued` (`LEASE_EXPIRED`).
  - Final attempt (`attempt_count >= max_attempts`) → `dead_letter` (`LEASE_EXPIRED_MAX_ATTEMPTS`).
- Future handlers performing durable business writes must call `verifyLeaseOwnershipTx(tx, fence)` inside their commit transaction. Fencing cannot undo irreversible external side effects.
