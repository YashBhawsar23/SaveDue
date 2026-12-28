# Stage 19 Addendum — Production Reliability and Immediate Background Processing

Baseline commit: `dc06a19` (`feature-testing`, matching deployed `origin/main` commit `652071b` / PR #21).
Zero paid services, zero new dependencies, zero database migrations (`0001`–`0018` unchanged), zero changes to `FORCE ROW LEVEL SECURITY`, restricted roles, AI provider (`openai/gpt-oss-20b`), or security invariants.

## 1. Current Architecture Audit

Previously:

- **Queue & worker execution:** Saved resources committed durable jobs to `app.background_jobs` inside owner-scoped PostgreSQL transactions. The API never spawned or woke the worker on enqueue.
- **Trigger latency:** Jobs waited up to ~20 minutes for Cloudflare Workers Free cron (`0,20,40 * * * *`) to call `POST /internal/worker/dispatch`. Automatic AI enrichment followed extraction inside the same batch only when sufficient remaining budget existed (`>= WORKER_HANDLER_TIMEOUT_MS`); otherwise it waited for the next 20-minute tick.
- **Cloudflare scheduler:** Retried `502`/`503`/`504` only once after `3,000 ms` (too short for a Render Free cold start) and could not distinguish Render proxy `502` HTML errors from SaveDue's structured JSON `502 unverified_outcome`. `wrangler.toml` did not explicitly set `workers_dev = false` or `preview_urls = false`.
- **Encrypted backups:** `scripts/db-prod-backup.mjs` correctly stripped inherited `PG*` variables to block `PGHOSTADDR`/`PGSERVICE`/`PGOPTIONS` injection, which inadvertently stripped `PGSSLROOTCERT` as well. On Windows, `pg_dump` fell back to `%APPDATA%\postgresql\root.crt`.
- **Operational metrics:** `GET /internal/ops/metrics` exposed process-level RSS and aggregate queue counts, but did not distinguish immediate vs. scheduled dispatches, wake-up coalescing, cleanup outcomes, infrastructure vs. application failures, `dueByType`, or Linux cgroup container memory.

## 2. Root-Cause Findings (Confirmed vs. Hypotheses)

| Finding                                         | Classification | Evidence                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~20-minute save-to-extraction delay             | Confirmed      | Enqueue paths committed rows to `app.background_jobs` without waking the worker; only Cloudflare cron (`0,20,40 * * * *`) dispatched batches.                                                                                                                                          |
| Encrypted backup CA failure on Windows          | Confirmed      | `buildSanitizedPgSubprocessEnv()` stripped `PGSSLROOTCERT` alongside unsafe `PG*` vars; `pg_dump` then required default `%APPDATA%\postgresql\root.crt`.                                                                                                                               |
| `502` failures on 08:30 / 08:40 / 09:10 IST     | Mixed          | Render historical logs were unavailable. Render Free cold starts exceeding the single `3s` retry are a plausible hypothesis; SaveDue's own `502 unverified_outcome` is an alternative confirmed code path. Both are now explicitly distinguished in scheduler classification and logs. |
| Instance-level memory visibility on Render Free | Confirmed      | Process RSS alone does not equal container peak usage. Linux cgroup v2/v1 files are probed on demand; if unavailable, metrics report `available: false` rather than estimating.                                                                                                        |

## 3. Hybrid Event-Driven + Scheduled-Recovery Architecture

```text
User Save / URL Change / Retry / Manual AI
   └─> Owner-scoped PG transaction commits resource + app.background_jobs row
   └─> HTTP 201/200/202 returns immediately (zero extraction/AI inside request)
   └─> Post-commit best-effort workerCoordinator.requestImmediateWakeup(reason)
         └─> Coalesces bursts (750ms default) into 1 single-slot worker child
         └─> Queues wake-ups arriving mid-batch (never silently dropped)
         └─> Worker drains extraction + auto-enrichment (same batch or bounded follow-up)
         └─> Cloudflare cron (0,20,40 * * * * and 10 3/15 * * *) recovers missed/failed/due work
```

**Audited enqueue paths:**

| Path                                                         | Triggers wake-up? | Exact condition                                          |
| ------------------------------------------------------------ | ----------------- | -------------------------------------------------------- |
| `POST /api/resources` (quick & full save)                    | Yes               | `result.ok && extraction.status === "queued"`            |
| `PATCH /api/resources/:resourceId`                           | URL change only   | `result.ok && result.extractionEnqueued === true`        |
| `POST /api/resources/:resourceId/extraction`                 | Yes               | `outcome.ok && outcome.outcome === "queued"`             |
| `POST /api/resources/:resourceId/enrichment`                 | Yes               | `outcome.ok && outcome.outcome === "queued"`             |
| Extraction → auto AI enrichment                              | Inside worker     | Same batch drain, or bounded `drainIncomplete` follow-up |
| Title/note/tag/favourite/archive/delete                      | No                | Does not enqueue extraction/AI jobs                      |
| Duplicate (`409`), invalid (`400`), consent/disabled (`422`) | No                | No job committed                                         |

## 4. Worker Coordination and Lifecycle

Implemented inside `apps/api/src/worker-dispatch.ts`:

- **Single-slot overlap protection:** Both `scheduled` and `immediate` dispatches share one mutex (`stats.running || stats.terminating`), including holding the slot until a timed-out OS child actually exits (`holdUntilChildExits`). Healthy active workers are never interrupted to prioritise another request.
- **Scheduled maintenance priority reservation (anti-starvation, mode-aware):** When an authenticated `POST /internal/worker/dispatch` request hits `409` while a worker is active or terminating, the API reserves the next released worker slot (`pendingScheduledMode`, strictly preferring `cleanup` over `batch`) for a bounded hold window (`DEFAULT_SCHEDULED_PRIORITY_HOLD_MS = 90s`), pauses immediate timers, returns `409` with `Retry-After: 10` and `priorityReserved: true`, and refuses to start immediate follow-ups until the scheduled retry completes or the reservation expires cleanly (`priorityReservationsExpired`, resuming pending immediate work). A lower-priority scheduled `batch` arriving while a `cleanup` reservation is active receives `409 cleanup_priority_reserved` (`Retry-After: 10`, incrementing `priorityYieldedBatch`) and **cannot** consume the cleanup reservation. Unauthenticated requests (`401`) never reserve priority.
- **Separate cooldown timestamps:** External scheduled calls enforce `WORKER_DISPATCH_MIN_INTERVAL_MS` (`60s` default) via `lastScheduledAcceptedAtMs`, returning `429` + `Retry-After`. Internal immediate wake-ups use `lastImmediateAcceptedAtMs`, so a user saving a link seconds before Cloudflare cron never puts scheduled `batch` or `cleanup` into `429` cooldown.
- **Coalescing & no lost wake-ups:** Bursts within `WORKER_IMMEDIATE_COALESCE_MS` (`750ms`) collapse into a single run. Wake-ups arriving while any worker is active (or while scheduled priority is reserved) set `pendingImmediateWakeup = true` and schedule a follow-up after release.
- **Bounded follow-up chaining & explicit deferral observability:** `apps/worker/src/engine.ts` sets `drainIncomplete: true` when stopping due to `WORKER_BATCH_SIZE` or `claim_skipped_insufficient_budget` (not on an empty queue). Clean immediate batches with `drainIncomplete: true` trigger up to `WORKER_IMMEDIATE_MAX_FOLLOW_UPS` (`3`) follow-ups. When a pending wake-up (or incomplete drain) reaches the follow-up limit, or is suppressed by failure cooldown, the coordinator explicitly increments `wakeupsDeferredToSchedule`, sets `lastDeferredReason` (`"follow_up_limit"` | `"failure_cooldown"` | `"scheduled_priority"`), emits a structured warning log (`worker_dispatch.immediate_deferred_followup_limit` / `worker_dispatch.immediate_deferred_failure_cooldown`), and leaves the durable PostgreSQL job safely queued for scheduled recovery or the next fresh save.
- **Failure backoff:** Failed, timed-out, unverified, or zero-success-degraded immediate runs apply `WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS` (`30s`) so retries stay governed by PostgreSQL `run_at` backoff and Cloudflare recovery. A subsequent healthy `completed` run from either source clears the failure cooldown.
- **Shutdown:** `onClose` sets `closed = true`, clears immediate and reservation timers, clears `pendingImmediateWakeup`, refuses new wake-ups, and aborts any active child.
- **Instant config rollback (requires restart):** Set `IMMEDIATE_WORKER_DISPATCH_ENABLED=false` in Render and restart/redeploy the service — all dispatch config flags are loaded once at startup (`loadApiConfig()`), not hot-reloaded dynamically.

## 5. Scheduler Retry and Recovery Policy

Updated in `infra/cloudflare-scheduler/src/index.mjs` and `wrangler.toml`:

- **Disabled unnecessary HTTP exposure:** Added `workers_dev = false` and `preview_urls = false` (cron-only worker).
- **Failure classification (`classifyErrorResponse`):**
  - Structured JSON `502 unverified_outcome`, `504 timeout`, and `500`/`5xx` `failed` → **0 retries** (`application_unverified_outcome` / `application_timeout` / `application_failed`).
  - `401` / `403` → **0 retries** (`auth_error`).
  - `400` / `404` / `3xx` redirects / invalid `200` bodies → **0 retries**.
  - `409` → bounded overlap retry aligned with the `55s` soft / `62.5s` hard worker execution budget (`OVERLAP_RETRY_DELAYS_MS = [10_000, 15_000, 20_000, 25_000]`, cumulative waits `10s, 25s, 45s, 70s` inside `maxTotalExecutionMs = 150s`, leaving `>= 80s` for the scheduled worker). A short `Retry-After` header never shrinks the intended backoff floor (`Math.max(baseDelayMs, Math.min(retryAfterMs, MAX_RETRY_AFTER_SLEEP_MS))`). Recognizes `cleanup_priority_reserved` explicitly. If retries exhaust, logs `scheduler.cleanup_missed` (for `cleanup`) or `scheduler.deferred_overlap` (for `batch`) with `failureClass: "active_worker_overlap"` and **never** reports success.
  - `429` → max 1 bounded retry if `Retry-After <= 15s` and fits remaining budget, else `deferred_cooldown`.
  - Non-JSON/empty/unrecognized upstream `502`/`503`/`504` and network/timeout errors → retryable `upstream_gateway` / `network_or_timeout`.
- **Cold-start-aware bounded backoff:** `TRANSIENT_RETRY_DELAYS_MS = [5_000, 15_000, 25_000]` (up to 4 total attempts, capped strictly within `MAX_TOTAL_EXECUTION_MS = 150_000`). On retryable `503`, valid `Retry-After` is honored up to `MAX_RETRY_AFTER_SLEEP_MS` (`15s`).
- **Schedules preserved:** `0,20,40 * * * *` (batch), `10 3 * * *` (primary cleanup), `10 15 * * *` (recovery cleanup). No keep-alive traffic added.

## 6. Backup Certificate Compatibility Fix

Updated in `scripts/db-prod-backup.mjs`:

- Added `resolveValidatedSslRootCert({ sslRootCertPath, allowLocalDrill, sourceEnv })`:
  - Accepts `--ssl-root-cert=PATH` (CLI precedence) or explicit `PGSSLROOTCERT`.
  - Rejects usage with `--allow-local-drill`, control characters, missing paths, non-regular files, and non-PEM files before connecting or spawning subprocesses.
  - Passes validated PEM content to `pg.Client` (`ssl.ca`) **and** forwards validated `PGSSLROOTCERT` to `pg_dump` / `pg_restore`, preserving `sslmode=verify-full` and `rejectUnauthorized: true`.
  - Keeps ALL other `PG*` variables (`PGHOSTADDR`, `PGSERVICE`, `PGOPTIONS`, `PGPASSFILE`, and unvalidated direct calls to `buildSanitizedPgSubprocessEnv`) strictly stripped.
- Added safe allowlisted error classification (`classifyPgToolError`): `missing_executable`, `timeout`, `certificate_missing`, `certificate_invalid` (including libpq hostname-mismatch wording `does not match host name`, `does not match ip address`, `server certificate for`), `authentication_failed`, `permission_denied`, `connection_failed`, fallback `meta.code ?? meta.name ?? "error"`. Never exposes raw stderr, URLs, passwords, or passphrases.
- Verified end-to-end against a real, disposable TLS 1.3 PostgreSQL 18.6 cluster on ephemeral loopback port `55433` (`hostssl ... scram-sha-256`, `hostnossl ... reject`): confirmed `pg.Client` TLSv1.3, `pg_dump` with `PGSSLROOTCERT`, `--ssl-root-cert` overriding wrong `PGSSLROOTCERT` + AES-256-GCM encrypted round-trip `pg_restore`, missing CA rejection, untrusted CA rejection (`certificate_invalid`), plaintext rejection, and hostname-mismatch rejection (`certificate_invalid`).
- Retains the existing default `%APPDATA%\postgresql\root.crt` workaround compatibility when `PGSSLROOTCERT` is unset.

## 7. Operational Observability Changes and Limitations

- **`GET /internal/ops/metrics`** (still gated by independent `OPS_METRICS_SECRET`, `Cache-Control: no-store`, zero PII/URLs/credentials):
  - `process.containerMemory`: probes Linux cgroup v2 (`memory.current`, `memory.max`, `memory.peak`) and v1 (`memory/memory.usage_in_bytes`, `memory.limit_in_bytes`, `memory.max_usage_in_bytes`) on demand; treats `"max"` / `>= 2^60` sentinels as `limitMb: null`; returns `{ available: false, version: null, currentMb: null, limitMb: null, peakMb: null }` when unavailable (e.g. Windows / restricted sysfs).
  - `workerDispatch.bySource.scheduled` & `workerDispatch.bySource.immediate`: separate runs, failures, degraded runs, overlap/cooldown rejections, wake-up requests, coalesced wake-ups, disabled drops, busy deferrals, cooldown deferrals, follow-up runs, and active timer/pending flags.
  - `workerDispatch.cleanup`: `totalRuns`, `totalSucceeded`, `totalFailed`, `lastRunAt`, `lastOutcome`, `lastDurationMs`.
  - `workerDispatch`: `infrastructureFailures`, `applicationFailures`, `interruptedRuns`, `totalDurationMs`, `avgDurationMs`, `maxDurationMs`.
  - `queue.dueByType`: bounded aggregate count (`LIMIT 20`, strict job-type regex) of currently due queued jobs alongside existing `oldestDueAgeSeconds`.
- **Limitations:** In-process counters still reset on Render restart/redeploy; cgroup v2/v1 availability depends on Render's live container runtime and must be verified post-deploy.

## 8. Security and Free-Tier Resource Implications

- Zero new managed services, zero extra worker processes per request (strictly single-slot `WORKER_CONCURRENCY=1`, `EXTRACTION_CONCURRENCY=1`, `WORKER_MAX_OLD_SPACE_MB=160`).
- Preserves `FORCE RLS`, per-user transactions, restricted DB roles, SSRF protections, AI consent/quotas, job lease fencing, Bearer secret auth, TLS `verify-full`, and zero raw credential logging.
- Optional environment variables (all safe defaults; no changes required in Render to enable immediate wake-up):
  - `IMMEDIATE_WORKER_DISPATCH_ENABLED` (default: `true` when `WORKER_DISPATCH_ENABLED=true`)
  - `WORKER_IMMEDIATE_COALESCE_MS` (default: `750`)
  - `WORKER_IMMEDIATE_MIN_INTERVAL_MS` (default: `5000`)
  - `WORKER_IMMEDIATE_MAX_FOLLOW_UPS` (default: `3`)
  - `WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS` (default: `30000`)

## 9. Verification Results (Local Isolated Environment)

- `npm run check` (`format:check`, `lint`, `typecheck`, `vitest run`, `build`): **PASSED** (`64/64` test files, `458/458` unit/component tests; 2 untouched files timed out under initial 2-core parallel load — `parser.test.ts` `4/4` and `stage06r3.test.tsx` `2/2` — and both passed cleanly on targeted rerun alongside `production-reliability.test.ts` `12/12`, `scheduler.test.mjs` `13/13`, and `db-prod-backup.test.ts` `6/6`).
- `npx vitest run infra/cloudflare-scheduler/scheduler.test.mjs`: **PASSED** (`13/13`).
- `scripts/db-prod-backup.test.ts`: **PASSED** (`6/6`).
- Real disposable TLS 1.3 PostgreSQL 18.6 backup/restore drill (port `55433`, destroyed after run): **PASSED** (`7/7` checks).
- `npm run test:integration` (PostgreSQL `18.6` on `127.0.0.1:55432`): **PASSED** (`24/24` files, `129/129` tests across full run + clean isolated reruns of `stage03r2.integration.test.ts` `6/6` and `stage09r.integration.test.ts` `4/4`; `immediate-dispatch.integration.test.ts` `2/2` passed in full run).
- `node scripts/db-backup-verify.mjs`: **PASSED** (`18` migrations restored, `15` `FORCE RLS`, `9` Stage 18 indexes, `wrongOwners: 0`, `publicSecurityDefinerExecuteCount: 0`, full cross-account & role isolation verified).
- `npm run test:e2e`: **PASSED** (`14/14` Chromium E2E + axe accessibility tests; `auth.spec.ts` timed out at `45s` during full post-integration load and passed cleanly in isolation at `42.4s`).
- `npm audit --audit-level=low`: **`found 0 vulnerabilities`**.
- `git diff --check`: clean.

_(Note: an earlier `;`-chained commit command reported exit code `1` strictly because its trailing `node scripts/pg-local.mjs status` returns exit code `1` when PostgreSQL is cleanly stopped — see `scripts/pg-local.mjs:410`. Staging, committing, and all checks succeeded.)_

## 10. Production Rollout and Rollback Procedure

1. Review & approve commits on `feature-testing`, push to `origin/feature-testing`, open PR, confirm GitHub Actions CI passes.
2. Merge PR into `main`.
3. Manually deploy the new `main` commit on Render (`autoDeploy: false`). No database migration is needed.
4. Deploy the updated Cloudflare scheduler (`infra/cloudflare-scheduler`) via `npx wrangler deploy` from that directory (confirm `workers.dev` and preview URLs are disabled; secrets remain untouched).
5. **Rollback:**
   - Disable immediate wake-up by setting `IMMEDIATE_WORKER_DISPATCH_ENABLED=false` in Render **and restarting/redeploying the service** (this flag is read once at API startup inside `loadApiConfig()`, not dynamically at runtime), OR
   - Redeploy previous approved commit `652071b` on Render.
   - Revert Cloudflare scheduler to prior version if needed.

## 11. Outstanding Live Verification Checklist

- [ ] Save a valid public link on live Render and confirm extraction completes quickly without waiting for the `:10/:30/:50` IST tick.
- [ ] Confirm automatic Groq AI enrichment follows extraction when consent is enabled and quota permits.
- [ ] Confirm `GET /internal/ops/metrics` reports `bySource.immediate`, `bySource.scheduled`, `cleanup`, `queue.dueByType`, and `process.containerMemory` (`available: true` with real limit/peak, or honestly `available: false`).
- [ ] Confirm Cloudflare Worker has `workers.dev` and preview URLs disabled and next scheduled batch + cleanup ticks emit structured logs (`failureClass`/`reason` if any upstream `502` occurs).
- [ ] Run encrypted backup locally using explicit `PGSSLROOTCERT=C:\Users\Yash\AppData\Local\SaveDue\cacert.pem` (or `--ssl-root-cert=...`) and confirm clean creation.
- [ ] Monitor Neon compute hours and Render free-instance memory over the first 24–48 hours.
