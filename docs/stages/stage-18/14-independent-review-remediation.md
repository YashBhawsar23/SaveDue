# Stage 18-R — Independent Review Remediation and Final Pre-Commit Corrections

## 1. Objective and Baseline

Stage 18-R (including final pre-commit corrections) resolves every finding from the independent reviews of Stage 18 and Stage 18-R, verifies the entire application and reusable verification scripts end-to-end, and packages the final evidence in `F:\saved-resources-stage-18-r2-review.zip`.

- **Repository:** `F:\saved-resources` (`feature-testing` at `d0beea0`)
- **Preserved archives:** `saved-resources-stage-18-review.zip`, `saved-resources-stage-18-r-review.zip`, and all earlier stage archives untouched
- **Migrations `0001`–`0018`:** Unchanged byte-for-byte
- **Dependencies / lockfile:** Zero new dependencies (`package-lock.json` untouched)
- **Preserved scope:** All approved Stages `01`–`17.1`, Stage 18 optimisations, redesigned auth-page theme alignment, and uncommitted private-beta deployment files (`render.yaml`, `docs/deployment/`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`, `apps/api/src/static-web.ts`, etc.)
- **Budget:** `NFR-COST-001` (₹0/\$0 per month) preserved

## 2. Final Pre-Commit Corrections (`FIX-01` – `FIX-04`)

### `FIX-01` — Verification-script database and external-service safety

- Extracted shared, unit-tested helpers into [stage18-verify-utils.mjs](file:///F:/saved-resources/scripts/stage18-verify-utils.mjs).
- Both [benchmark-stage18.mjs](file:///F:/saved-resources/scripts/benchmark-stage18.mjs) and [audit-stage18-ui.mjs](file:///F:/saved-resources/scripts/audit-stage18-ui.mjs) now:
  - Load disallowed dev/prod URLs from `.env`, `.env.migrate`, `.env.worker`, `.env.local`, and `process.env` (`loadDisallowedDevEnv`).
  - Use `loadTestDatabaseConfig`, `loadTestMigrationDatabaseUrl`, `loadTestWorkerDatabaseConfig` (benchmark), `loadTestOwnerDatabaseConfig` (UI audit), `assertSameTestDatabaseTarget`, and `assertIsolatedTestTarget` (rejecting `NODE_ENV=production`, non-loopback hosts, port `5432` without explicit CI override, non-`*_test` databases, and ambiguous query overrides).
  - Verify connected identity **on every checked-out PostgreSQL client** via `withVerifiedClient` (`verifyConnectedDatabaseIdentity` for migrator/app/worker; `verifyOwnerDatabaseConnection` for owner) before fixture creation, queries, or cleanup.
  - Corrected `REMINDER_EMAIL_PROVIDER="disabled"` to **`REMINDER_EMAIL_TRANSPORT="disabled"`**; explicitly set `AI_PROVIDER="disabled"` and `EMAIL_TRANSPORT="local-outbox"`.
  - Use `buildSanitizedChildEnv` (minimal OS env allowlist only — zero raw `...process.env` secret leakage into API, preview, or worker children).
  - Refuse to run worker benchmarks when unrelated `queued`/`running` jobs exist in `app.background_jobs`, and seed ineligible `example.invalid` URLs so zero outbound fetches occur.
  - Bind ephemeral free loopback ports (`getFreePort`) and check premature child exit in `waitForHttp` to prevent accidental attachment to unrelated processes.
  - Fixed a real bug caught by the new unit tests: `readScopedEnvFile(fileName, { rootDir })` requires an options object rather than a string second argument.

### `FIX-02` — Bounded worker lifecycle and fail-closed cleanup

- `startBoundedWorkerProcess` attaches `error` and `exit` listeners **immediately** on spawn (before concurrent API requests), enforces a bounded deadline (`30,000 ms`), **records `timedOut = true` synchronously before awaiting termination** (so a subsequent `exit(0)` emitted during cleanup cannot override the timeout error), kills process trees on timeout, tracks non-overlapping RSS polling (`clearInterval` + await in-flight before settling), and **rejects** on spawn failure, timeout, signal kill, or non-zero exit code.
- Caught and fixed a real worker startup bug during Gate 9b: `WORKER_BATCH_BUDGET_MS: "20000"` required an explicit `WORKER_HANDLER_TIMEOUT_MS: "10000"` (default `60000` exceeded `batchBudgetMs`).
- `assertNoWorkerDiscoverableWork` runs in **both Phase 1 and Phase 4** using existing restricted roles (no weakened permissions or RLS bypass, no deletion of unrelated fixtures) and fails closed if **any** queued/running jobs, due scheduled reminders, or pending auto-enrichments exist — catching that plain `example.invalid` URLs previously queued 2 extraction jobs; switching to query-bearing `https://bench-api.example.invalid/...?bench=1` parks them in `awaiting_consent` with strictly `0` queued jobs, `0` due reminders, and `0` pending auto-enrichments.
- `runWithCleanup` executes **every** cleanup step even after earlier failures, never checks out a cleanup DB client when `createdUserIds.length === 0`, never swallows cleanup errors, fails when required cleanup fails, and preserves `primaryErr` as `cause` when both execution and cleanup fail.
- Deterministic unit tests in [stage18-verify-utils.test.ts](file:///F:/saved-resources/scripts/stage18-verify-utils.test.ts) (`12/12` pass) verify early non-zero exit, spawn failure, timeout, timeout-vs-`exit(0)` cleanup race, discovery-isolation refusal (due reminder, pending auto-enrichment, queued job), failed identity verification, port collision, dev-credential collision, secret env stripping, and incomplete cleanup.

### `FIX-03` — Accurate fail-closed evidence, real 3-browser auth flows & a11y fixes

- **Strict HTTP validation:** `assertHttpStatus` checks every warmup and sample response in `benchmark-stage18.mjs`.
- **True alternating production A/B:** `runInterleavedAb` executes strict `A,B,A,B,A,B,A,B,A,B` alternation on the **complete production `related-resources-repo.ts` SQL** vs the correlated baseline and asserts **`rankingParity: true`** at every scale ([stage18-r2-benchmark.json](file:///F:/saved-resources/docs/stages/stage-18/benchmarks/stage18-r2-benchmark.json)):
  - `100` rows: `32.731 ms` (`628` hits) → **`17.672 ms` (`175` hits, `-72.1%` hits, `-46.0%` time)**
  - `1,000` rows: `213.061 ms` (`13,827` hits) → **`173.040 ms` (`2,563` hits, `-81.5%` hits, `-18.8%` faster)**
  - `10,000` rows: `2,215.737 ms` (`91,281` hits) → **`1,385.531 ms` (`3,512` hits, `1.60×` faster / `26.0×` fewer hits)**
- **Live Authenticated API (151 resources, [stage18-r2-benchmark.json](file:///F:/saved-resources/docs/stages/stage-18/benchmarks/stage18-r2-benchmark.json)):**
  - `POST /api/resources` (`201`): **`13.17 ms`**
  - `GET /api/dashboard` (`200`): **`38.376 ms` med / `41.685 ms` p95** (`25.60 req/s`)
  - `GET /api/resources?limit=20` (`200`): **`12.188 ms` med / `15.388 ms` p95** (`80.14 req/s`)
  - `GET /api/resources?q=PostgreSQL&limit=20` (`200`): **`23.307 ms` med / `39.633 ms` p95** (`38.64 req/s`)
  - `GET /api/resources/:id` (`200`): **`9.407 ms` med / `18.871 ms` p95** (`102.07 req/s`)
  - `GET /api/resources/:id/related?limit=5` (`200`): **`43.900 ms` med / `63.158 ms` p95** (`20.75 req/s`)
  - `GET /api/reminders?limit=20` (`200`): **`8.117 ms` med / `9.053 ms` p95** (`122.38 req/s`)
  - `GET /api/notifications?limit=20` (`200`): **`7.746 ms` med / `8.602 ms` p95** (`127.27 req/s`)
  - Concurrent with **`empty_queue_discovery_only`** worker `--mode=batch` (`exitCode: 0`, `1,299.68 ms`, sampled RSS `71.79 MB`; **0 queued jobs, 0 due reminders, 0 pending auto-enrichments — does NOT represent active job processing or peak extraction-parser memory**): Dashboard `61.773 ms` med / `95.405 ms` p95, Library `15.895 ms` med / `18.050 ms` p95.
  - API RSS (Windows lab): idle `108.41 MB`, post-load `132.97 MB`; active DB connections `5`; driver event-loop lag `30.93 ms` med / `34.93 ms` p95.
- **Fail-closed UI audit & real single-origin proxy ([stage18-r2-ui-audit.json](file:///F:/saved-resources/docs/stages/stage-18/benchmarks/stage18-r2-ui-audit.json)):**
  - Replaced Playwright `page.route` interception (which folded `Set-Cookie` headers and caused WebKit sign-in to time out) with a real single-origin `node:http` reverse proxy inside `audit-stage18-ui.mjs`.
  - Clearly separates `totalAxeScans: 19` from `totalOverflowChecks: 133` (`19 × 7`), `totalOverflowFailures: 0`, `totalPageErrors: 0`, `chunkRecoveryCheck: { recoveryAlertShown: true, unhandledPageErrors: 0 }`.
  - **Sequential 3-browser verification (public `/`, `/register` + real authenticated `/sign-in` → `/app/dashboard` → `/app/owner` at `1280px` and `320px`):** **Chromium `PASS`**, **Firefox `PASS`**, **WebKit `PASS`** (`overflow320: false`, `pageErrors: 0`).
  - Added visible mobile-card screenshot **[07-owner-directory-mobile-320.png](file:///F:/saved-resources/docs/stages/stage-18/screenshots/07-owner-directory-mobile-320.png)** confirming long Unicode email wrapping across 3 lines inside the `320px` card with zero overflow.
- **Application a11y & preload regression fixes:**
  - [RouteBoundary.tsx](file:///F:/saved-resources/apps/web/src/components/RouteBoundary.tsx#L100-L128): Moved `aria-busy="true"` into a sibling decorative spinner wrapper so `<p role="status" aria-live="polite">` is **outside any `aria-busy="true"` subtree** (`status.closest('[aria-busy="true"]') === null`).
  - [App.tsx](file:///F:/saved-resources/apps/web/src/App.tsx#L124-L148): Exported `ProtectedWorkspace` and updated [stage18.test.tsx](file:///F:/saved-resources/apps/web/src/stage18.test.tsx#L94-L162) to mount the **actual** `ProtectedWorkspace` with rejected `preload` and mocked rejected `ProtectedShell`, verifying `0` `unhandledrejection` events.

### Earlier Stage 18-R Fixes Preserved

- `FIX-S18R-01`: Live populated screenshots (`04-dashboard-*`, `06-detail-*`, `07-owner-*`).
- `FIX-S18R-03`: Split bulk test in [stage06r2.test.tsx](file:///F:/saved-resources/apps/web/src/stage06r2.test.tsx#L716-L895) into 4 independent focused tests with shared `setupBulkTest()` + `/api/notifications/unread-count` mock.
- `FIX-S18R-05`: StrictMode-safe monotonic `ToastProvider` IDs and `useEffect`-reconciled per-toast timers.
- `FIX-S18R-06`: Auth-page copy updated to `"No ads or third-party trackers"`.
- `S18-FE-08`: `UnsubscribePage` initial mount URL scrub switched to `useLayoutEffect` so `?token=` clears synchronously before paint.

## 3. Complete Final Frozen-Snapshot Verification (`FIX-04`)

| Gate                               | Command / Scope                                                                                                                                          | Result                                                                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Reproducible install            | `npm ci`                                                                                                                                                 | **PASS** (`406` packages added, `418` audited, `0 vulnerabilities`)                                                                                                              |
| 2. Full check & build              | `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`)                                                                                   | **PASS** (`57/57` files, **`409/409`** tests; entry `index-Dews5AqJ.js` `348.22 kB` / `103.86 kB` gz, 0 Vite warnings)                                                           |
| 3. Full V8 coverage                | `npm run test:coverage` (hit parallel V8 contention on `stage13-1.test.tsx`: `405/407`), then full sequential `npx vitest run --coverage --maxWorkers=1` | **PASS** (`57/57` files, **`407/407`** tests prior to final 2 script tests; `55.75%` stmts, `49.45%` branches, `59.98%` funcs, `57.61%` lines)                                   |
| 4. Focused regressions             | `vitest run scripts/stage18-verify-utils.test.ts scripts/safety.test.ts scripts/review-archive.test.ts`                                                  | **PASS** (`3/3` files, **`34/34`** tests; `stage18-verify-utils.test.ts` `12/12`)                                                                                                |
| 5. Dependency audit                | `npm audit --audit-level=low`                                                                                                                            | **PASS** (`0 vulnerabilities`)                                                                                                                                                   |
| 6. Migration history               | `node scripts/verify-migration-history.mjs`                                                                                                              | **PASS** (`8/8` checks: `0001–0018`, `0018+0017` down/up, `0016` refusal, `0014..0006` preservation, quota backfill)                                                             |
| 7. PostgreSQL integration          | `npm run test:integration`                                                                                                                               | **PASS** (`23/23` files, **`126/126`** tests)                                                                                                                                    |
| 8. Full Playwright E2E             | `npm run test:e2e` (Chromium)                                                                                                                            | **PASS** (`14/14` tests, `4.6m`, `stage17r.spec.ts` `1.4s`)                                                                                                                      |
| 9a. UI audit (3 browsers)          | `node scripts/audit-stage18-ui.mjs` → `stage18-r2-ui-audit.json`                                                                                         | **PASS** (`19/19` populated, `19` axe scans / `0` violations, `133` overflow checks / `0` failures, `0` page errors, chunk recovery `PASS`, Chromium/Firefox/WebKit auth `PASS`) |
| 9b. Production A/B & runtime bench | `node scripts/benchmark-stage18.mjs` → `stage18-r2-benchmark.json`                                                                                       | **PASS** (10k `related` `1.60×` faster / `26.0×` fewer hits, ranking parity `true`, `empty_queue_discovery_only` worker `exitCode: 0`, `1,299.68 ms`, sampled RSS `71.79 MB`)    |
| 10. Leak scan & diff hygiene       | Node 29-chunk scan, `git diff --check`, `pg-local status`                                                                                                | **PASS** (`hits: []`, `OwnerDashboardPage-Czv_6AS7.js` isolated, migrations `0001–0017` & `package-lock.json` untouched, `pg-local` stopped)                                     |

> **Honest note on Gate 9b test rate-limit reset:** Running `audit-stage18-ui.mjs` (3 sign-ins) + earlier `benchmark-stage18.mjs` runs against `127.0.0.1` hit the atomic DB sign-in limiter (`429`). Prior to the final passing benchmark run, stale rows in `app.rate_limits` were cleared strictly inside the identity-verified isolated test database (`127.0.0.1:55432`, `saved_resources_test`).

## 4. Environment-Dependent Limitations & Accepted Trade-Offs

- **Not available locally (Windows dev host):** Live screen-reader narration (NVDA, VoiceOver, TalkBack), manual 200%/400% OS-level zoom sessions, physical mobile devices (iOS Safari / Android Chrome), real Linux `512 MB` container RSS / field CWV, and POSIX process-group kill (`KI-08`).
- **Accepted trade-offs:** Query-time `to_tsvector()` without stored `tsvector`/GIN until library scale warrants write/storage overhead; `worker_threads` sandbox (`C-01`) with single-process host pacer (`C-08`); external cron invoking `--mode=batch` / `--mode=cleanup` on Neon Free instead of continuous 30s polling (`S18-W-02`).

## 5. Gate Status

Stage 18-R final pre-commit corrections are **complete and stopped at the independent-approval gate**. Zero commit, push, merge, deployment, or Stage 19 actions were taken.
