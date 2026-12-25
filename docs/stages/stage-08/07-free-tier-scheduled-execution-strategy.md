# 07 — Free-Tier Scheduled Execution Strategy

> **Verification status:** Architecture design only. **No** external scheduler (Cloudflare Workers, GitHub Actions cron, or otherwise) has been provisioned or tested against a hosted environment.

## 1. Free-Tier Execution Constraints

- **Budget (`NFR-COST-001`):** ₹0 / \$0/month — no always-on paid worker dyno, no Redis, no artificial keep-alive traffic.
- **Render Free:** Sleeps after 15 minutes of HTTP inactivity; ~512 MB RAM; cold-start latency on wake.
- **Neon Free:** Scales compute to zero when idle; 100 CU-hours/month; tight connection limits.

## 2. Evaluated Free-Tier Trigger Options (Official Docs Check, 2026-12-25)

| Option                                                            | Published Free-Tier Limits                                                                                                                                                      | Trade-offs                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cloudflare Workers Cron Triggers** (recommended future adapter) | `10 ms` CPU time/invocation, `100,000` requests/day shared pool, `5` Cron Triggers/account, `50` subrequests, `128 MB` memory, minimum 1-min interval, **no automatic retries** | Lightweight authenticated HTTP trigger calling a bounded batch endpoint (note: `10 ms` CPU only awaits I/O cleanly — keep parsing/hashing on Render). |
| **GitHub Actions `schedule:`**                                    | Free minutes on public/private repos; cron jitter/delays common (often several minutes late)                                                                                    | Good backup/low-frequency sweep (e.g. cleanup/overdue reconciliation), poor precision for reminders.                                                  |
| **Local `continuous` mode**                                       | Unlimited locally                                                                                                                                                               | Dev/testing only; never requires paid hosting.                                                                                                        |

## 3. Proposed Future Hosted Adapter Contract (Deferred)

Stage 08 ships the reusable bounded executor `runWorkerBatch()` and CLI `npm run worker:batch` — **no unauthenticated HTTP trigger endpoint is exposed**. When a hosted scheduler is approved in a later stage:

1. **Authentication & replay protection:** Dedicated high-entropy bearer secret or HMAC-SHA256 signature with timestamp window (`<= 60s`) + nonce tracking.
2. **Duplicate/concurrent invocations:** Safe by construction via PostgreSQL `FOR UPDATE SKIP LOCKED`, short atomic leases, and owner-scoped idempotency.
3. **Cold start & budget:** Bounded `WORKER_BATCH_SIZE` and `WORKER_BATCH_BUDGET_MS` sized below edge HTTP timeout; backlog drains across subsequent ticks safely.
4. **Overdue reminder reconciliation (Stage 11–12):** Queries `run_at <= now()` naturally catches up after sleep/outage without losing jobs.
5. **Quota exhaustion:** On exhaustion, skip execution cleanly without losing durable queued rows or disabling security checks.
