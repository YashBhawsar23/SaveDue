# 02 — Implementation Plan

## Scope Summary

Stage 08 establishes the durable PostgreSQL-backed background job infrastructure without introducing future-stage business handlers (webpage extraction, AI enrichment, reminders, or notification delivery).

## Workstreams

1. **ADR & Shared Contracts:** `docs/decisions/0019-postgresql-durable-job-queue.md` and `packages/shared/src/jobs.ts` (browser-safe Zod schemas, canonical payload serialization, retry backoff, timing hierarchy validation, sanitised error codes).
2. **Migration `0007_background_jobs.sql`:** Additive table `app.background_jobs` with strict `CHECK` state machine, composite FK `(user_id, resource_id)` `ON DELETE CASCADE`, 5 targeted indexes, `FORCE ROW LEVEL SECURITY`, zero `SECURITY DEFINER` functions, and `stage-08` readiness marker.
3. **Isolated Worker Role Provisioning:** Extend `scripts/db-bootstrap-roles.mjs` for `saved_resources_worker` and `saved_resources_test_worker`; add `loadWorkerDatabaseConfig` / `loadTestWorkerDatabaseConfig` in `packages/database/src/config.ts`; add `.env.worker.example` and update `.env*.example` placeholders.
4. **Queue Producer & Worker Repository (`packages/database/src/jobs-repo.ts`):** Transactional `enqueueJob` (idempotent + conflict detection), `cancelQueuedJob`, `reclaimExpiredLeases`, `claimJobs` (`FOR UPDATE SKIP LOCKED`), `renewJobLease`, `verifyLeaseOwnershipTx`, `completeJobSucceeded`, `failJobAttempt`, `cleanupTerminalJobs`, `inspectQueueStats`.
5. **Worker Engine & CLI (`apps/worker/src/`):** `errors.ts`, `registry.ts`, `config.ts`, `engine.ts`, updated `worker.ts` (smoke compatibility) and `index.ts` (`smoke | batch | continuous | inspect`).
6. **Tests, Benchmarks, CI & Docs:** Unit tests, live PG 18.6 integration tests (`jobs.integration.test.ts` & `worker.integration.test.ts` including real child-process `SIGKILL` crash recovery), `scripts/benchmark-queue.mjs` (100 & 1,000 jobs), CI workflow updates, Stage 08 docs + ops runbook, and verified `F:\saved-resources-stage-08-review.zip`.
