# 09 — Security Verification

## 1. Controls Implemented and Verified

| Security Domain               | Control / Test Evidence                                                                                                                                                                                                             |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role isolation                | Dedicated `saved_resources_worker` / `_test_worker` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`). Zero fallback to app/migration/admin credentials.                                                                |
| Worker table denial (`42501`) | Verified against live PG 18.6: worker denied `SELECT` on `users`, `sessions`, `accounts`, `verifications`, `rate_limits`, `user_preferences`, `resources`, `categories`, `tags`, `resource_tags`, `personal_notes`, `pgmigrations`. |
| Worker immutable columns      | Worker denied `INSERT` on `app.background_jobs` and `UPDATE` on `user_id`, `payload`, `job_type`, `resource_id`, `idempotency_key`, `max_attempts`, `requested_run_at`, `request_schedule_kind`.                                    |
| Worker delete restriction     | RLS policy forbids worker deleting `queued` or `running` rows (verified `rowCount === 0` on queued job).                                                                                                                            |
| App anti-forgery              | App runtime denied `INSERT` of `running`/forged leases, denied `UPDATE` on `attempt_count` and `succeeded` (`42501`), and denied direct `DELETE` after migration `0008` (`42501`).                                                  |
| Cross-account composite FK    | Enqueueing User A job referencing User B resource rejected with PostgreSQL `23503`.                                                                                                                                                 |
| Cross-account RLS             | Bob cannot read or cancel Alice's queued jobs.                                                                                                                                                                                      |
| Authoritative lease fencing   | Lock-first `FOR SHARE`/`FOR UPDATE` + `clock_timestamp()` verified under held transactions and row-lock contention (`FIX-S8R-04`).                                                                                                  |
| Payload & prototype hardening | Depth `8`, nodes `256`, array `64`, key `64`, cycles, `__proto__`/`constructor`/`prototype`, `undefined`, sparse arrays, and PG `jsonb::text` byte size enforced (`<= 4096` B).                                                     |
| Log sanitisation              | Structured logs emit sanitised event names and bounded uppercase `errorCode` only — zero raw error messages, stacks, URLs, payloads, or credentials.                                                                                |
| Zero `SECURITY DEFINER`       | No `SECURITY DEFINER` functions created in migrations `0007` or `0008`.                                                                                                                                                             |
| Test fail-closed safety       | `loadTestWorkerDatabaseConfig` rejects dev DBs, role collisions, and missing URLs; `dbGuard` prevents destructive cleanup without verified identity.                                                                                |
| No public job/retry endpoint  | No public enqueue, retry, status, or operator HTTP route exposed.                                                                                                                                                                   |
| No new runtime dependencies   | Reuses `@saved-resources/database` workspace package and `pg@8.23.1`.                                                                                                                                                               |

## 2. Residual Risks

- **At-least-once external side effects:** Lease fencing cannot undo irreversible external actions performed before a crash; future Stage 09–12 handlers must use idempotency keys or reconciliation.
- **Unverified hosted environment:** Remote Neon TLS role checks, Render sleep/wake timing, and future Cloudflare Cron Trigger authentication remain **NOT VERIFIED** until later deployment.
