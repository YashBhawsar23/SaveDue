# Stage 19 — Observability, Health Checks and Alerting

## 1. Zero-Dependency Telemetry Design

No paid APM or monitoring SaaS is required (`NFR-COST-001`).

| Surface         | Path                        | Auth                          | Exposure                                             | Contents                                                                                                                                                                                                                                                                                                    |
| --------------- | --------------------------- | ----------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Liveness        | `GET /health`               | Public                        | Open                                                 | Process alive check (no DB query). Used as Render `healthCheckPath`.                                                                                                                                                                                                                                        |
| Readiness       | `GET /ready`                | Public                        | Open                                                 | Bounded PostgreSQL probe (`DATABASE_READINESS_TIMEOUT_MS=2000`).                                                                                                                                                                                                                                            |
| Ops Metrics     | `GET /internal/ops/metrics` | Bearer (`OPS_METRICS_SECRET`) | `404` when disabled; hidden from OpenAPI; `no-store` | Aggregate-only JSON: uptime, Node version, RSS/heap/external MB, bounded 500-sample HTTP latency (`p50`/`p95`/`p99`), status buckets (`2xx`–`5xx`), in-flight count, DB pool counts, worker dispatch counters (`running`, `terminating`, `totalDegradedRuns`), allowlisted `workerEvents`, and queue stats. |
| Structured Logs | `stdout` / `stderr`         | Render Dashboard              | Internal                                             | Redacted Fastify JSON logs plus bounded, strictly allowlisted worker events forwarded through `ingestAllowlistedWorkerLogLine()`.                                                                                                                                                                           |

## 2. Allowlisted Worker Operational Events (`FIX-S19R-07`)

`apps/api/src/worker-dispatch.ts` captures bounded child `stdout`/`stderr` JSON lines (`<= 4,096 B/line`, `<= 200 lines/run`) and tracks aggregate counters only (zero raw URLs, user IDs, emails, payloads, or error messages):

- Extraction: `extractionSucceeded`, `extractionFailed`
- AI enrichment: `aiSucceeded`, `aiProviderFailed`, `aiQuotaExhausted`
- Email delivery: `emailSent`, `emailFailed`, `emailQuotaDeferred`, `emailExhausted`
- Reminder discovery: `remindersDiscoveredInApp`, `remindersDiscoveredEmail`, `remindersReopenedSuppressed`
- Job & lifecycle: `jobsClaimed`, `jobsSucceeded`, `jobsRetried`, `jobsDeadLettered`, `jobsTimedOut`, `jobsInterrupted`, `cleanupDeletedJobs`, `droppedLogLines`, `lastWorkerRssMb`, `peakWorkerRssMb`

`POST /internal/worker/dispatch` distinguishes **process completion** (`completed`) from **job failures inside the batch** (`completed_with_failures`) and returns the numeric `jobs` summary.

## 3. Recommended Zero-Cost Monitoring (Gate C)

1. Render deploy/crash email alerts and `5 GB/mo` egress checks.
2. Cloudflare Workers Cron observability logs (`[observability] enabled = true` in `wrangler.toml`).
3. Brevo daily quota monitoring (`100/day` reminder cap reserves `>= 200/day` for auth mail).
4. Weekly Neon CU-hour check (`45–54 CU-hrs/mo` scheduler-only at `0,20,40`; switch to `0,30` if nearing `80/mo`).
