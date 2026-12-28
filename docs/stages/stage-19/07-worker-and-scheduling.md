# Stage 19 — Scheduled Worker Dispatch and Cloudflare Scheduler

## 1. Coherent End-to-End Execution Deadline Hierarchy (`FIX-S19R-01` & `FIX-S19R2-02`)

`computeWorkerTimingHierarchy(WORKER_DISPATCH_TIMEOUT_MS)` in `apps/api/src/worker-dispatch.ts` coordinates parent dispatch supervision with every phase inside the spawned worker child via `WORKER_DEADLINE_AT_MS` (converted immediately to a monotonic deadline in `apps/worker/src/index.ts`):

| Budget Layer                                                     | Default (`timeoutMs = 55,000 ms`) | Purpose                                                                                |
| ---------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| Soft dispatch deadline (`WORKER_DISPATCH_TIMEOUT_MS`)            | `55,000 ms` (max `120,000 ms`)    | Parent triggers `SIGTERM` on the worker child                                          |
| Shutdown reserve (`min(7s, max(1s, 15% of timeoutMs))`)          | `7,000 ms`                        | Graceful `SIGTERM` (`5s`) + bounded pool close (`<= 1.5s`) + `500 ms` exit buffer      |
| Shared end-to-end deadline (`WORKER_DEADLINE_AT_MS`)             | `now + 48,000 ms`                 | Subtracts DB init + reconciliation (`<= 8s`) + discovery (`<= 8s`) **before** claiming |
| Single handler timeout (`WORKER_HANDLER_TIMEOUT_MS`)             | `30,000 ms`                       | Exceeds extraction (`15s` net + `5s` parse) and AI (`12s` provider)                    |
| Minimum remaining budget to claim (`WORKER_MIN_CLAIM_BUDGET_MS`) | `25,000 ms`                       | Never claims work when insufficient time remains                                       |
| Lease duration / heartbeat interval                              | `60,000 ms` / `15,000 ms`         | Strictly satisfies `validateQueueTimingPolicy`                                         |
| Parent `SIGTERM` → `SIGKILL` escalation (`sigtermEscalationMs`)  | `6,000 ms` (`t = 61,000 ms`)      | `shutdownGraceMs + 1,000 ms`                                                           |
| Output drain grace (`streamDrainGraceMs`)                        | `1,500 ms`                        | Bounded wait after OS exit for stdout/stderr completion summary flush                  |
| **Reconciled hard dispatch settle bound (`hardDeadlineMs`)**     | **`62,500 ms`**                   | `timeoutMs + sigtermEscalationMs + streamDrainGraceMs` (inside `120s` scheduler cap)   |

- **Reliable outcome reporting (`FIX-S19R2-04` & Final Pre-Commit FIX-02):** OS `exit` and stream `close` are tracked separately (`<= 1.5s` drain wait). Machine-readable control events (`worker.batch_complete`, `worker.cleanup_complete`, `worker.auto_enrichment_reconciled`, discovery/reconcile errors, outcome events) always emit regardless of `LOG_LEVEL`. Completion summaries are strictly validated without defaulting missing/malformed counters to zero; contradictory counters, duplicate/mixed-mode summaries, and missing summaries on exit `0` all return HTTP **`502 unverified_outcome`**. Retries, discovery errors, auto-enrichment reconciliation failures/aborts, lease losses, stale claims, dead-letters, timeouts, interruptions, or non-completed `batchStatus` report `200 completed_with_failures`.
- **Child-lifetime overlap safety:** Timed-out workers keep `stats.running = true` and `stats.terminating = true` until the OS child exits, returning `409 terminating`.

## 2. Version-Controlled Cloudflare Workers Free Scheduler (`FIX-S19R-03` & `FIX-S19R2-03`)

Implemented in `infra/cloudflare-scheduler/` (zero deps, `10 ms` CPU cap, `50` subrequests/run, `5` crons/account):

- Public HTTP `fetch()` returns `404 no-store`.
- Strict `https://` `/internal/worker/dispatch` validation; `redirect: "manual"` rejects `3xx` without forwarding Bearer secrets.
- Bounded `120s` fetch deadline + `16 KiB` streaming response limit.
- Strict HTTP `200` JSON validation (`status`, `mode`, `durationMs`, `jobs`, `batchStatus`/`cleanupComplete`, non-contradictory status). Rejects HTML, `{}`, `{"status":"failed"}`, mode mismatches, and oversized responses.
- Non-overlapping UTC cron schedules (3 of 5 free triggers):
  - `0,20,40 * * * *` → `batch` (default)
  - `0,30 * * * *` → `batch` (tested cost-saving fallback, ~33% fewer Neon wakes)
  - `10 3 * * *` → `cleanup` (primary)
  - `10 15 * * *` → `cleanup` (idempotent recovery window)
- `409` → `deferred_overlap` (0 retries); `429` → 1 bounded retry if `Retry-After <= 15s` else `deferred_cooldown`; upstream non-JSON `502`/`503`/`504`/network → bounded cold-start backoff (`5s, 15s, 25s`, max 4 attempts inside `150s`); structured app `502 unverified_outcome` / `504 timeout` / `400`/`401`/`403`/`404`/`500` → 0 retries.

> Updated in [21-production-reliability-and-immediate-processing.md](21-production-reliability-and-immediate-processing.md) with hybrid post-commit immediate worker wake-up coordination, `workers_dev = false` / `preview_urls = false`, and structured failure classification.
