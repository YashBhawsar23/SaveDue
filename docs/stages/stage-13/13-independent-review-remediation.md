# Stage 13-R — Independent Review Remediation

## 1. Overview & Classification

Following independent review of Stage 13 (`F:\saved-resources-stage-13-review.zip`), six targeted findings (`FIX-S13R-01` through `FIX-S13R-06`) were confirmed against the actual repository source and resolved without redesigning the dashboard, modifying migrations `0001`–`0014`, introducing new dependencies, or starting Stage 13.1 / Stage 14.

- **Status:** **READY FOR INDEPENDENT STAGE 13-R REVIEW**
- **Approved Stage 12 `main` baseline:** `0f17b8b`
- **Branch:** `feature-testing` (uncommitted; zero commits, pushes, merges, or deployments performed)
- **Preserved Stage 13 archive:** `F:\saved-resources-stage-13-review.zip`
- **Stage 13-R archive:** `F:\saved-resources-stage-13-r-review.zip`

## 2. Finding-by-Finding Root Cause & Remediation

### FIX-S13R-01 — Authoritative processing status reconciliation

- **Confirmed root cause:** `packages/database/src/dashboard-repo.ts` read raw `ext.extraction_status`, `ext.last_error_code`, `enr.enrichment_status`, and `enr.last_error_code` columns without joining `app.background_jobs`. Orphaned, cancelled, dead-lettered, lease-expired, or succeeded-without-result rows could diverge from Library and Resource Detail APIs.
- **Pre-fix evidence:** In `s13-bench.mjs` (which seeds extraction/enrichment rows with `active_job_id = NULL`), Stage 13 reported `processingActive: 9`. After remediation, the identical script reports `processingActive: 0`, confirming orphaned rows are no longer treated as active work.
- **Corrections:**
  - Reused `EFFECTIVE_EXTRACTION_STATUS_FROM_JOIN_SQL`, `EFFECTIVE_EXTRACTION_ERROR_FROM_JOIN_SQL` (`extractions-repo.ts`, aliases `e`/`j`) and `EFFECTIVE_ENRICHMENT_STATUS_FROM_JOIN_SQL`, `EFFECTIVE_ENRICHMENT_ERROR_FROM_JOIN_SQL` (`enrichments-repo.ts`, aliases `en`/`ej`) with owner-scoped `LEFT JOIN app.background_jobs` in Q1, Q2, and Q3 of `packages/database/src/dashboard-repo.ts`.
  - Preserved unique-resource counting when both extraction and enrichment are active for one resource.
  - Added `pendingAutoEnrichment` (summary) and `autoEnrichmentPending` (processing preview items) in `packages/shared/src/dashboard.ts` and `dashboard-repo.ts` to report eligible `auto_enrichment_pending = true` rows honestly as awaiting reconciliation (`Awaiting AI queue` / `Awaiting AI reconciliation`) without falsely counting them as queued or enqueueing jobs from the read path.
  - Maintained strictly **5** bounded read-only SQL data queries.
- **Regression coverage:** Updated `apps/api/src/dashboard.integration.test.ts` fixture to seed real `app.background_jobs` rows (respecting least privilege and RLS) and added a dedicated 9-case test verifying queued, running, lease-expired (`TIMEOUT`), cancelled (`EXTRACTION_CANCELLED`), dead-letter (`DNS_TIMEOUT`), succeeded-without-result (`PARSE_FAILED`), missing job (`RETRIES_EXHAUSTED`), eligible pending auto-enrichment reconciliation, and dual-active unique counting with exact Library (`GET /api/resources`) and Detail (`GET /api/resources/:id`) parity. Added UI honesty test in `apps/web/src/stage13.test.tsx`.

### FIX-S13R-02 — Bounded dashboard freshness

- **Confirmed root cause:** `DashboardPage.tsx` had no periodic refresh or visibility-aware refresh, `query-client.tsx` disabled `refetchOnWindowFocus`, and `dashboardQuery.isError || !data` replaced valid rendered data on transient background refresh failures. Meanwhile `AppShell.tsx` continued its 60s unread poll even while Dashboard was mounted and silently returned `0` on unread-count fetch errors.
- **Corrections:**
  - Configured `dashboardQuery` in `apps/web/src/pages/DashboardPage.tsx` with `staleTime: 15_000`, `refetchOnWindowFocus: true`, `refetchIntervalInBackground: false`, and visibility-aware `refetchInterval` (`20_000` ms while `processingActive > 0`, `60_000` ms when idle, `false` when hidden).
  - Added a `visibilitychange` listener refreshing stale data on return to a visible tab, plus auth-expiry handling (`handleAuthExpiry`) guarded by session generation.
  - Synced `queryKeys.notificationUnreadCount(userId)` directly from the dashboard snapshot inside `queryFn` (guarded by `isCurrentSession(capturedGen)`).
  - Updated `DashboardPage.tsx` to preserve previously loaded valid data with a non-destructive warning alert (`"Refresh paused"`) and `Retry` button on transient background refresh failures. Full error state (never fake zeros) still renders when `!data`.
  - Updated `apps/web/src/components/layout/AppShell.tsx` to pause its unread poll and focus-refetch while on `/app/dashboard` and throw on failed unread-count responses so React Query retains the prior valid count rather than replacing it with `0`.
- **Regression coverage:** `FIX-S13R-02` test in `apps/web/src/stage13.test.tsx` verifies unread-count cache sync and preservation of prior valid dashboard content during a transient `503` refresh failure.

### FIX-S13R-03 — Cache invalidation correctness

- **Confirmed root cause:** Completing a resource (`progressStatus === "completed"`) from `DashboardPage.tsx` did not invalidate `queryKeys.reminders(userId)` even though Stage 11 transactionally cancels active reminders. `ProfileSettingsPage` (`AccountPages.tsx`) did not invalidate `dashboard`, `reminders`, or `resourceList` on timezone changes. `LibraryPage.tsx` and `ResourceDetailPage.tsx` missed reminder/notification invalidations on archive/delete/bulk actions.
- **Corrections:**
  - `apps/web/src/pages/DashboardPage.tsx`: invalidate `queryKeys.reminders(userId)` on `vars.patch.status !== undefined || vars.patch.progressStatus === "completed"`.
  - `apps/web/src/pages/AccountPages.tsx`: when `previousTimezone !== res.data.preferences.timezone`, invalidate `dashboard(uid)`, `reminders(uid)`, and `resourceList(uid)`.
  - `apps/web/src/pages/LibraryPage.tsx`: invalidate `reminders(userId)` on status patch / bulk archive/delete, and `notifications(userId)` on single/bulk delete.
  - `apps/web/src/pages/ResourceDetailPage.tsx`: invalidate `reminders(userId)` and `notifications(userId)` alongside `resourceList` and `dashboard`.
- **Regression coverage:** `FIX-S13R-03` test in `apps/web/src/stage13.test.tsx` verifies `reminders`, `dashboard`, and `resourceList` invalidations after resource completion and after timezone change (`America/New_York`).

### FIX-S13R-04 — Processing section navigation

- **Confirmed root cause:** The `Processing` `StatTile` passed `to="#dashboard-processing"` to custom `<Link>`, whose `sanitizeReturnPath` rejects fragment-only destinations.
- **Corrections:** Added optional `onClick` mode (rendering a styled `<button type="button">`) to `StatTile` in `apps/web/src/pages/DashboardPage.tsx`. Clicking `Processing` stays on `/app/dashboard`, scrolls `#dashboard-processing` into view (honouring `prefers-reduced-motion`), and focuses `#dashboard-processing-heading` (`tabIndex={-1}`). `sanitizeReturnPath` and Stage 07 history protections remain untouched.
- **Regression coverage:** Verified in both `apps/web/src/stage13.test.tsx` (`FIX-S13R-04`) and `tests/e2e/stage13.spec.ts` (asserting URL remains `/app/dashboard` and `"Processing overview"` heading is focused).

### FIX-S13R-05 — Dashboard response validation

- **Confirmed root cause:** `apps/web/src/lib/dashboard-api.ts` skipped validation of `processing.items` contents, enum membership for extraction/enrichment statuses, `activeReminder`, nested `reminder.resource` fields, `reminder.source`, `notification.resourceStatus`, integer bounds on versions/counters, ISO datetime formats, and preview array length bounds.
- **Corrections:** Strengthened `isDashboardResponse` (exported, browser-safe, zero Zod pulled into client bundle) using pure status allow-lists (`EXTRACTION_STATUSES`, `ENRICHMENT_STATUSES`) and strict checks across all consumed fields, counters, nested objects, nullables, versions (`>= 1`), ISO-8601 datetimes, and `<= DASHBOARD_PREVIEW_LIMIT` array bounds.
- **Regression coverage:** `FIX-S13R-05` test in `apps/web/src/stage13.test.tsx` rejects negative/float counters, malformed processing items, unknown extraction/enrichment statuses, invalid nested `activeReminder`, invalid nested `reminder.resource` version, unknown reminder `source`, and invalid notification `resourceStatus`.

### FIX-S13R-06 — Transaction safety

- **Confirmed root cause:** `dashboard-repo.ts` maintained a duplicate `withConsistentReadOnlyUserTx` helper that issued `ROLLBACK` after a failed `COMMIT` and did not unconditionally set `destroy = true` if that `ROLLBACK` succeeded.
- **Corrections:**
  - Extended `WithTransactionOptions` in `packages/database/src/transactions.ts` with allow-listed `isolationLevel?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE"` and `readOnly?: boolean` (defaulting to plain `"BEGIN"` so zero existing repositories change behaviour).
  - Removed `withConsistentReadOnlyUserTx` from `packages/database/src/dashboard-repo.ts` and reused `withUserTransaction(pool, userId, ..., { isolationLevel: "REPEATABLE READ", readOnly: true })`.
- **Regression coverage:** Added `FIX-S13R-06` unit test in `packages/database/src/database.test.ts` verifying success, empty `userId` pre-connect rejection, callback failure (`ROLLBACK` + healthy release), `BEGIN` failure (destroy, no `ROLLBACK`), `COMMIT` failure (destroy, no `ROLLBACK`, error preserved), and `ROLLBACK` failure (destroy, original error preserved).

## 3. Roadmap Deferral Updates

Updated `docs/product/development-roadmap.md` to record:

- **Bookmark imports** (Stage 14) and **Browser Extension** (Stage 15) as **deferred**, retaining their future implementation plans.
- **CSV/JSON export and full account-data export** (Stage 14) remain explicitly within future release scope.

## 4. Verification Summary & Metrics

All final gates ran with exit code `0` against Node.js 26.15.1 and isolated PostgreSQL 18.6 (`127.0.0.1:55432`):

| Verification Step                                                      | Result                                                                                                                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | **PASS** (`43/43` files, `324/324` tests)                                                                                                                                            |
| `npx vitest run --coverage --maxWorkers=1`                             | **PASS** (`53.65%` stmts, `47.24%` branch, `56.49%` funcs, `55.57%` lines; `dashboard-api.ts` `100%` lines/funcs & `91.08%` branch; `transactions.ts` `92.45%` lines & `100%` funcs) |
| `npm audit --audit-level=low`                                          | **PASS** (`0` vulnerabilities)                                                                                                                                                       |
| Web bundle leak scan (`apps/web/dist`)                                 | **PASS** (`WEB_BUNDLE_LEAK_CHECK=CLEAN`)                                                                                                                                             |
| `npm run db:status` / `npm run db:status:test`                         | **PASS** (`0001`–`0014` applied, `pending: []`)                                                                                                                                      |
| `dashboard.integration.test.ts` × 5 consecutive repeats                | **PASS** (`5/5` runs, `3/3` tests each)                                                                                                                                              |
| `npm run test:integration`                                             | **PASS** (`20/20` files, `110/110` tests, `244.51s`)                                                                                                                                 |
| `npm run test:e2e`                                                     | **PASS** (`9/9` specs, `2.8m`, incl. `stage13.spec.ts` `8.7s`)                                                                                                                       |
| `git diff --check` / `git diff --cached --check`                       | **PASS**                                                                                                                                                                             |
| Migrations integrity (`packages/database/migrations/`)                 | **PASS** (empty diff; `0001`–`0014` unchanged)                                                                                                                                       |

### Performance & Bundle Impact (vs Stage 13)

| Metric                                          |                                         Stage 13 |                                        Stage 13-R |                               Delta |
| ----------------------------------------------- | -----------------------------------------------: | ------------------------------------------------: | ----------------------------------: |
| `dist/assets/index-*.js`                        |                   `537.17 kB` / `145.44 kB` gzip |                    `541.78 kB` / `146.86 kB` gzip |    `+4.61 kB` raw (`+1.42 kB` gzip) |
| `dist/assets/index-*.css`                       |                      `34.00 kB` / `7.08 kB` gzip |                       `34.08 kB` / `7.10 kB` gzip |    `+0.08 kB` raw (`+0.02 kB` gzip) |
| SQL data queries per snapshot                   |                                              `5` |                                               `5` |                                 `0` |
| 100 resources (`p50` / `p95` / payload / RSS)   | `20.74 ms` / `98.55 ms` / `16,583 B` / `66.9 MB` | `32.45 ms` / `123.24 ms` / `16,770 B` / `67.5 MB` |     Authoritative job join overhead |
| 1,000 resources (`p50` / `p95` / payload / RSS) | `25.66 ms` / `45.51 ms` / `16,666 B` / `70.9 MB` |  `39.98 ms` / `63.04 ms` / `16,853 B` / `71.6 MB` | `+14.32 ms` `p50` (exec `1.007 ms`) |

## 5. Remaining Limitations

- **Remote CI pending:** Stage 13-R is uncommitted and has not been pushed; GitHub Actions runs after approval and push.
- **Vite chunk-size warning (pre-existing since Stage 12):** `541.78 kB` raw JS chunk triggers Vite's informational `> 500 kB` warning; route-level code splitting remains scheduled for Stage 18.
- **No `dashboard-routes.ts` unit-test file:** Auth, rate limit, headers, OpenAPI path, isolation, leaks, and query bounds remain covered via `api.test.ts`, `dashboard.integration.test.ts` (× 5 repeats), and `stage13.spec.ts`.
