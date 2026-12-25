# ADR-0019: PostgreSQL-Backed Durable Background Job Queue

- **Status:** Accepted
- **Date:** 2026-12-25
- **Supersedes / Extends:** [ADR-0007](0007-separate-background-worker.md)

## Context

Stage 08 replaces the Stage 01 worker smoke stub with durable, secure, observable background job execution supporting future webpage extraction (Stage 09), AI enrichment (Stage 10), reminders (Stage 11), notification delivery (Stage 12), and imports (Stage 14).

The project operates under `NFR-COST-001` (₹0 / \$0 recurring monthly expenditure) with PostgreSQL 18 as the sole relational data store, no Redis, no paid queue broker, and no mandatory always-running paid worker service.

## Alternatives Considered

1. **Redis + BullMQ:** Rejected. Introduces a new mandatory infrastructure dependency, breaks zero-cost single-database operation, and splits transactional enqueue semantics across two datastores (creating dual-write failure modes when saving a resource and its job).
2. **External PostgreSQL queue library (`pg-boss` / `graphile-worker`):** Evaluated. Both add hidden migration/schema ownership alongside `node-pg-migrate`, expand runtime dependency surface, and require adapting their roles/tables to our strict per-table `FORCE ROW LEVEL SECURITY` and least-privilege role split (`app` vs `worker` vs `migrator`).
3. **In-memory queue:** Rejected. Loses jobs on restarts, crashes, and free-tier sleep/spin-down cycles.
4. **Custom lightweight PostgreSQL queue (`app.background_jobs`):** Selected. Reuses existing `pg@8.23.1`, `node-pg-migrate@9.0.1`, transactional `withUserTransaction`, composite `(user_id, resource_id)` FK ownership, `FOR UPDATE SKIP LOCKED`, and explicit PostgreSQL column/RLS separation with zero new runtime dependencies.

## Decision

Implement a durable, provider-independent background job queue directly inside PostgreSQL (`0007_background_jobs.sql`):

- **Schema:** `app.background_jobs` with strict `CHECK` state-machine constraints, bounded `jsonb` payloads (`<= 4096` bytes, no raw page HTML/notes/secrets/credentials), owner-scoped `UNIQUE (user_id, idempotency_key)`, and composite `(user_id, resource_id)` FK `ON DELETE CASCADE`.
- **Role separation:**
  - Dedicated restricted worker role (`saved_resources_worker` / `saved_resources_test_worker`) with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`, granted queue claim/lease/transition/terminal-cleanup privileges only — zero access to `users`, `sessions`, `accounts`, `verifications`, `resources`, `personal_notes`, or `pgmigrations`.
  - Application runtime role (`saved_resources_app` / `saved_resources_test_app`) can enqueue `queued` jobs transactionally, read its owner-scoped jobs, delete its owner-scoped jobs, and cancel its own `queued` jobs — PostgreSQL column grants + RLS forbid forging leases, claiming jobs, setting `running`/`succeeded`/`dead_letter`, or touching another owner's jobs.
  - Zero `SECURITY DEFINER` functions required.
- **Execution engine (`apps/worker`):** Supports `smoke`, `batch` (capacity-aware bounded one-shot executor suitable for future authenticated free-tier scheduled triggers), `continuous` (local polling with bounded idle backoff; halts on unresolved non-cooperative work), `inspect` (aggregate read-only operator stats), and `cleanup` (bounded terminal retention deletion).
- **Concurrency & fencing:** Short atomic `FOR UPDATE SKIP LOCKED` claim commits strictly `batchSize: 1` per available execution slot before handler execution begins (no prefetch batch starvation). Every claim issues a fresh `lease_token` UUID using authoritative PostgreSQL wall-clock time (`clock_timestamp()`). Pre-start verification (`verifyClaimedJobFenceForStart`), heartbeat, success, failure, and retry writes lock the target row first (`FOR SHARE` / `FOR UPDATE`) and evaluate `lease_expires_at > date_trunc('milliseconds', clock_timestamp())` strictly after lock acquisition.
- **Immutable enqueue identity (migration `0008`):** `UNIQUE (user_id, idempotency_key)` compares `(user_id, job_type, resource_id, canonical payload, max_attempts, request_schedule_kind, requested_run_at)`. Retrying a job mutates `run_at` only; legacy pre-`0008` rows (`request_schedule_kind IS NULL`) fail closed with `JobIdempotencyConflictError`.
- **Tightened app runtime privilege (migration `0008`):** Direct `DELETE` on `app.background_jobs` is revoked from `saved_resources_app` / `saved_resources_test_app` because user cancellation uses `cancelQueuedJob()` and resource/account FK cascades execute as the table owner.

## Delivery Guarantee Distinction

This queue explicitly distinguishes three properties:

1. **At-least-once execution:** A job may run more than once if a worker crashes, loses DB connectivity, or misses a heartbeat after starting work.
2. **Exclusive ownership of a currently valid lease:** At most one worker holds a matching unexpired `(lease_token, lease_owner)` at any database instant.
3. **Idempotent committed business effects:** Future handlers perform business writes inside transactions that verify current lease ownership (`verifyLeaseOwnershipTx`) or enforce domain-level idempotency keys.

This architecture **does not claim exactly-once external execution**. A worker can crash after performing an irreversible external side effect (such as sending an email or calling a remote API) and before recording `succeeded`. Future handlers must therefore implement idempotency keys or reconciliation against external state.

## Retention, Cleanup and Idempotency Trade-off

Terminal jobs (`succeeded`, `dead_letter`, `cancelled`) are pruned via bounded batched cleanup (`cleanupTerminalJobs`), never removing `queued` or `running` rows. Deleting a terminal row frees its `(user_id, idempotency_key)` slot; consequently, idempotency deduplication applies for the active lifetime of the job plus the configured retention window (default 7 days).

## Free-Tier Compatibility

- No Redis, Kafka, RabbitMQ, or mandatory always-on paid worker hosting.
- `batch` mode provides a clean, bounded executor compatible with future authenticated scheduled triggers (e.g. Cloudflare Workers Cron Triggers invoking a protected endpoint or equivalent free scheduler). Hosted scheduling is deferred and not verified in Stage 08.
- Cold starts and Neon scale-to-zero are handled safely via durable persistence and bounded reconnect/poll backoff; no artificial keep-alive traffic is used.

## Reconsideration Triggers

Revisit if sustained queue volume exceeds what single-table PostgreSQL `FOR UPDATE SKIP LOCKED` polling handles comfortably (typically thousands of jobs/second), or if dedicated multi-region pub/sub routing becomes a verified product requirement.
