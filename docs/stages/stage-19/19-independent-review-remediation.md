# Stage 19-R — Independent Review Remediation Report

## 1. Summary

All eight findings (`FIX-S19R-01` through `FIX-S19R-08`) from the independent review of Stage 19 have been reproduced, remediated, regression-tested, and verified locally on `feature-testing` (baseline `3ea9a07`, PR #18).

- **Historical migrations `0001`–`0018`:** Unchanged byte-for-byte.
- **Dependencies / `package-lock.json`:** Unchanged (`0` new runtime dependencies; `0` audit vulnerabilities).
- **Mandatory zero-cost constraint (`NFR-COST-001`):** Preserved (`$0` / `₹0` per month; retains Brevo without purchasing a custom domain).
- **Accounts:** Owner has already created Render, Neon, Brevo, Groq, and Cloudflare accounts. No external cloud resources were provisioned or deployed during Stage 19-R.
- **Original Stage 19 archive:** `F:\saved-resources-stage-19-review.zip` preserved untouched.

## 2. Finding-by-Finding Remediation

### `FIX-S19R-01` — Worker execution deadline hierarchy (High)

- **Root cause:** `apps/api/src/worker-dispatch.ts` capped `WORKER_HANDLER_TIMEOUT_MS` at `10,000 ms` and `WORKER_DISPATCH_TIMEOUT_MS` at `25,000 ms`, shorter than `EXTRACTION_LIMITS.TOTAL_NETWORK_TIMEOUT_MS (15s) + PARSE_TIMEOUT_MS (5s) = 20s` and `AI_LIMITS.PROVIDER_TIMEOUT_MS (12s)` plus DB finalisation. The engine also did not refuse claims when remaining budget was below a minimum threshold, and `stats.running` could clear before a timed-out OS child exited.
- **Fix:**
  - Raised `WORKER_DISPATCH_TIMEOUT_MS` default to `55,000 ms` (max `120,000 ms`) in `apps/api/src/config.ts`, `render.yaml`, and `.env.example`.
  - Added `computeWorkerTimingHierarchy()` in `apps/api/src/worker-dispatch.ts` yielding `43s` batch budget, `30s` handler timeout, `25s` min-claim budget, `60s` lease, `15s` heartbeat, `5s` shutdown grace, and `12s` startup/shutdown reserve. Mathematically satisfies `validateQueueTimingPolicy` across outer timeouts.
  - Added `WORKER_MIN_CLAIM_BUDGET_MS` to `apps/worker/src/config.ts` and claim-budget guard in `apps/worker/src/engine.ts` (never claims a job when remaining budget is below explicit minimum, or below `WORKER_HANDLER_TIMEOUT_MS` after the first job in a batch).
  - Tracked `childExited` and `exitedPromise` in `worker-dispatch.ts`; holds `stats.running = true` and `stats.terminating = true` (returning `409 terminating`) until the OS child process actually exits.
- **Regression tests:** `apps/api/src/stage19.test.ts` (timing hierarchy + `terminating` overlap mutex) and `apps/worker/src/stage19r.test.ts` (first-claim skip + post-20s-extraction second-claim skip).

### `FIX-S19R-02` — Recoverable and securely restored database (High)

- **Root cause:** `scripts/db-backup-verify.mjs` ran `pg_dump`/`pg_restore` with `--no-owner --no-privileges` and checked only administrative row counts — it did not demonstrate restoration of the 4-role model, ownership, ACLs, `FORCE RLS`, or `SECURITY DEFINER` restrictions. It also missed that `0017_owner_admin_readonly.sql` only auto-grants `saved_resources_owner` for `saved_resources_dev` / `saved_resources_test` (not Neon `neondb`), and `12-backup-recovery-and-rollback.md` mentioned an invalid `db:migrate:prod -- down` command.
- **Fix:**
  - Added `docs/deployment/private-beta/remediation/sql/01b-post-migration-owner-grants.sql` (preserving `0017` byte-for-byte).
  - Rebuilt `scripts/db-backup-verify.mjs` to create 4 fresh restricted roles + 2 disposable DBs, apply `0001`–`0018` as `migRole` + post-migration owner grants, seed **Alice & Bob** (2 synthetic accounts with categories, resources, notes, reminder), perform full-ACL `pg_dump` via the documented `BYPASSRLS` backup identity (bounded `timeout: 60s`), verify wrong-key AND tampered-ciphertext rejection, restore with `pg_restore --exit-on-error --single-transaction`, verify `pg_catalog` invariants (`wrongOwners = 0`, `15` `FORCE RLS`, `0` `PUBLIC EXECUTE` on `SECURITY DEFINER`, `9/9` Stage 18 indexes, `'stage-12'`), and connect directly as `appRole`, `workerRole`, and `ownerRole` to assert real cross-user isolation and permission denials.
  - Implemented Stage 17-grade strict cleanup tracking (every DB, role, and temp dir tracked; cleanup errors never suppressed; primary error preserved; sanitized exec failures).
  - Removed `db:migrate:prod -- down` from `12-backup-recovery-and-rollback.md` (strictly forward-only in production).
- **Verification:** `node scripts/db-backup-verify.mjs` — **PASS** (`235,347 B` plain / `235,398 B` encrypted, `wrongKeyRejected: true`, `tamperRejected: true`, `wrongOwners: 0`, `publicSecurityDefinerExecuteCount: 0`, `forcedRlsTables: 15`, `stage18IndexesFound: 9`, `unsetVisible: 0`, `aliceVisible: 1`, `bobVisible: 1`, `ownerVisibleUsers: 2`).

### `FIX-S19R-03` — Reliable Cloudflare Worker scheduler (High)

- **Root cause:** `*/20 * * * *` collided with `0 3 * * *` at `03:00 UTC`, no version-controlled scheduler existed, and the snippet treated `409`/`429` silently as success.
- **Fix:**
  - Verified Cloudflare Workers Free limits (`5` crons/account, `10 ms` CPU cap, network wait excluded from CPU, `50` subrequests/run, `100k` req/day, no built-in retries).
  - Implemented `infra/cloudflare-scheduler/wrangler.toml`, `src/index.mjs`, and `scheduler.test.mjs` using 3 non-overlapping UTC crons (`0,20,40 * * * *` batch, `10 3 * * *` cleanup, `10 15 * * *` idempotent cleanup recovery).
  - Strict `https://` `/internal/worker/dispatch` URL check, `404` public HTTP response, explicit `deferred_overlap` (`409`) and `deferred_cooldown` (`429`) outcomes (never silently classified as success), 1 bounded retry for transient `502`/`503`/`504`/network/short-`Retry-After`, 0 retries on `400`/`401`/`403`/`404`/`500`.
- **Regression tests:** `infra/cloudflare-scheduler/scheduler.test.mjs` (wired into `vitest.config.ts`).

### `FIX-S19R-04` — AI configuration & mandatory owner functionality (Medium)

- **Root cause:** `AI_PROVIDER` and `AI_ENRICHMENT_ENABLED` were not reconciled across API/worker/blueprint, and owner admin + unattended scheduling were listed as optional post-beta items.
- **Fix:** Reconciled `AI_PROVIDER`, `AI_ENRICHMENT_ENABLED`, and `AI_API_KEY` in `apps/api/src/config.ts`, `enrichment-routes.ts`, `dashboard-routes.ts`, `render.yaml`, and `.env.example` (fails closed on contradictions while keeping existing non-prod test fixtures green). Promoted Stage 17.1 owner admin and unattended Cloudflare scheduling to **mandatory Gate C verification items** in `17-owner-setup-checklist.md`.
- **Regression tests:** `apps/api/src/stage19.test.ts` (contradictory combinations + production `test-deterministic` rejection).

### `FIX-S19R-05` — Accurate concurrent memory & performance verification (Medium)

- **Root cause:** Original script measured RSS only before/after sequential steps, missed active AI enrichment, and lacked strict fail-closed assertions.
- **Fix:** Rebuilt `scripts/measure-prod-memory.mjs` as a clearly labeled **`test-mode laboratory simulation`** that samples the **full process tree** (API + spawned worker child) every `150 ms` during **simultaneous** concurrent API requests, active worker dispatch (`resource.enrich` + due reminder discovery + local-outbox email), and active `parseHtmlIsolated` parsing. Fixed Windows `[uint32]`→`[int]` PID cast in `Win32_Process` traversal. Fails hard if parser fails, `reminderEmailsSent < 1`, `aiSucceeded < 1`, `status5xx !== 0`, `samples.length < 2`, or cleanup fails. Clarified `WORKER_MAX_OLD_SPACE_MB=160` caps only V8 old-generation heap, not total worker RSS.
- **Measured result (local Windows lab):** `4` tree samples (`2` processes), peak combined API+worker tree **`181.74 MB`** (`121.19` API + `60.62` child), worker self-reported **`79.32 MB`**, separate parser delta **`+15.82 MB`**, estimated peak **`197.56 MB`** (`3/3` jobs succeeded, `aiSucceeded: 1`, `emailSent: 1`, `outbox: 1`). Real Linux `512 MB` cgroup RSS remains **`NOT VERIFIED`** until Gate C.

### `FIX-S19R-06` — Production configuration safety (High)

- **Root cause:** `WORKER_DISPATCH_SECRET === OPS_METRICS_SECRET` was not rejected, `DATABASE_URL` / `DATABASE_WORKER_URL` / `DATABASE_OWNER_URL` did not verify shared managed-DB logical target (accounting for Neon `-pooler` vs direct hosts), and enabled reminder-email config was not validated before accepting prod traffic.
- **Fix:** Added `normalizeManagedHostRoot()` and `assertCompatibleManagedDatabaseTargets()` in `packages/database/src/config.ts` (exported via `index.ts`), enforced pairwise distinctness of all 3 secrets and production `REMINDER_*` validation in `apps/api/src/config.ts`, and called target compatibility checks at startup in `apps/api/src/index.ts`.
- **Regression tests:** `apps/api/src/stage19.test.ts`.

### `FIX-S19R-07` — Operational observability (Medium)

- **Root cause:** `worker-dispatch.ts` discarded all child stderr/stdout and could not distinguish dispatch exit `0` from individual job failures inside a batch.
- **Fix:** Added bounded line consumer (`<= 4,096 B/line`, `<= 200 lines/run`) and strict allowlist parser `ingestAllowlistedWorkerLogLine()` covering extraction, AI, email, reminder discovery, job counts, cleanup counts, dropped lines, and worker `rssMb` (`worker.batch_complete` & `worker.cleanup_complete`). Added `completed_with_failures` outcome and numeric `jobs` summary to dispatch responses and `GET /internal/ops/metrics`.
- **Regression tests:** `apps/api/src/stage19.test.ts` + live capture verified by `measure-prod-memory.mjs` (`droppedLogLines: 0`, `aiSucceeded: 1`, `emailSent: 1`, `peakWorkerRssMb: 79.32`).

### `FIX-S19R-08` — Release, cost, backup cleanup & docs safety (Medium)

- **Fix:**
  - Updated `.github/workflows/deploy-approval.yml` with `permissions: { contents: read, checks: read }`, `origin/main` ancestry verification, GitHub Actions CI check verification for the exact SHA, bundle leak scan, and honest GitHub Free private-repo environment-protection documentation.
  - Corrected Neon Free CU-hour model in `03-provider-and-cost-analysis.md` and `13-performance-and-resource-model.md` (`72` runs/day × `5–6 min` × `30 days` × `0.25 CU` = **`45–54 CU-hrs/mo`** scheduler-only; **`~55–94 CU-hrs/mo`** with user activity + bursts; `*/30` fallback = `30–36 CU-hrs/mo`).
  - Reconciled combined Brevo `300/day` quota (`100/day` reminder cap, `>= 200/day` auth headroom, retain Brevo without custom domain pending Gate C deliverability test).
  - Added superseded banners to obsolete `docs/deployment/private-beta/` entry docs and documented exact required operator placeholders (`[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, `[OWNER_CONTACT_EMAIL]`) in `17-owner-setup-checklist.md`.

## 3. Final Verification Results (Stage 19-R)

| Check                                                                  | Result                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Clean `npm ci`                                                         | **PASS** (`406` packages, `0` vulnerabilities)                                                                                                                                                                                                                           |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | **PASS** — `0` errors/warnings, **`61/61` test files (`429/429` tests)**, `0` Vite warnings, entry `index-Bi7wjl8z.js` (`349.55 kB` raw / `104.12 kB` gzip)                                                                                                              |
| `npm audit --audit-level=low`                                          | **PASS** (`0` vulnerabilities)                                                                                                                                                                                                                                           |
| Production bundle leak scan                                            | **PASS** (`30` chunks, `0` leaks; `OwnerDashboardPage` & `LegalPages` isolated)                                                                                                                                                                                          |
| `node scripts/verify-migration-history.mjs` (`0001`–`0018`)            | **PASS** (all 8 checks)                                                                                                                                                                                                                                                  |
| `node scripts/db-backup-verify.mjs` (full-ACL, 4-role, Alice/Bob RLS)  | **PASS** (`235,347 B` plain / `235,398 B` encrypted, wrong-key & tamper rejected, `wrongOwners: 0`, `publicSecurityDefinerExecuteCount: 0`, `15` `FORCE RLS`, `9/9` Stage 18 indexes, `unset: 0`, `alice: 1`, `bob: 1`, `owner: 2`, strict cleanup clean)                |
| `node scripts/measure-prod-memory.mjs` (test-mode lab simulation)      | **PASS** (`4` tree samples, `2` processes, peak combined **`181.74 MB`**, worker self-reported **`79.32 MB`**, parser delta **`+15.82 MB`**, est. peak **`197.56 MB`**, `3/3` jobs, `aiSucceeded: 1`, `emailSent: 1`, `outbox: 1`, `droppedLogLines: 0`, `status5xx: 0`) |
| `npm run test:integration` (PostgreSQL `18.6`)                         | **PASS** (**`23/23` files, `126/126` tests**)                                                                                                                                                                                                                            |
| `npx playwright test` (Chromium E2E + `axe-core`)                      | **PASS** (**`14/14` tests**, incl. fixed `stage10.spec.ts` + `stage11.spec.ts` with `AI_PROVIDER=test-deterministic`)                                                                                                                                                    |
| Cross-browser responsive & WCAG 2.2 AA `axe-core`                      | **PASS** (**`30/30` checks** across Chromium, Firefox, WebKit on `/`, `/sign-in`, `/privacy`, `/terms`, `/contact` at `1440×900` & `320×700`)                                                                                                                            |
| `packages/database/migrations/` & `package-lock.json`                  | **PASS** (`0` changes)                                                                                                                                                                                                                                                   |
| `git diff --check` & `git diff --cached --check`                       | **PASS** (clean)                                                                                                                                                                                                                                                         |

## 4. Explicitly NOT Verified (Gate C — Requires Live Cloud Provisioning)

- Live Render Free Linux `512 MB` cgroup RSS and cold-start latency.
- Live Neon Free PostgreSQL 18 role provisioning, `01b-post-migration-owner-grants.sql`, `sslmode=verify-full`, CU-hour burn, and `6-hr` Instant Restore.
- Live Brevo no-domain single-sender inbox deliverability (Gmail/Outlook), SPF/DKIM/DMARC, and HTTPS unsubscribe flow.
- Live Groq Free ZDR toggle and active free-tier quotas (`AI_PROVIDER=disabled` / `AI_ENRICHMENT_ENABLED=false` until verified).
- Live Cloudflare Workers Free Cron deployment (`infra/cloudflare-scheduler/`) and unattended execution logs.
- Mandatory Stage 17.1 live owner administration verification (`/app/owner`).
- Finalized operator legal details (`[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, `[OWNER_CONTACT_EMAIL]`) before external beta users access `/privacy`, `/terms`, `/contact`.
