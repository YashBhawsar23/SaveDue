# Stage 16-R — Independent Review Remediation

**Date:** 2026-12-26
**Repository:** `F:\saved-resources` (`feature-testing`, approved `origin/main` baseline `d04bae7`)
**Runtime:** Node.js `26.15.1` · PostgreSQL `18.6` (isolated local instance) · Playwright Chromium

## 1. Summary

All four Stage 16 independent-review findings (`FIX-S16R-01` through `FIX-S16R-04`), retrieval evaluation threshold enforcement, real-browser Stage 16 E2E + `320px` accessibility testing, documentation corrections, and roadmap SHA updates are complete. Semantic search (`pgvector`/embeddings), persisted smart collections, extra quota infrastructure, Stage 14, and Stage 15 remain explicitly deferred. Zero new runtime dependencies and zero new migrations (`0001`–`0014` untouched).

## 2. Findings & Remediation

### FIX-S16R-01 (HIGH) — Fail-Closed Database Test Safety

- **Changes:**
  - [`apps/api/src/intelligence.integration.test.ts`](file:///F:/saved-resources/apps/api/src/intelligence.integration.test.ts): migrated to `createVerifiedTestDbGuard()` with `keepMigrationPool: true`, verifying both runtime and migration pools (`requireRestricted: true`) before migrations, fixtures, or SQL; runs `runMigrationsUp({ dbClient: migClient })` on the pre-verified client; removed broad `DELETE FROM app.rate_limits` (uses test-only `AUTH_RATE_LIMIT_*_MAX: "100"`); scopes cleanup strictly to exact created synthetic users; closes all resources safely in `finally`.
  - [`scripts/eval-retrieval.mjs`](file:///F:/saved-resources/scripts/eval-retrieval.mjs): imports `createVerifiedTestDbGuard()` directly from `../tests/support/verified-test-db.ts` (supported natively by Node.js 26.15.1), verifies both pools before `runMigrationsUp({ dbClient: migClient })`, scopes cleanup strictly to exact created synthetic users, and closes pools cleanly on error.
  - [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts): uses `createVerifiedTestDbGuard()` for fail-closed verification and scoped teardown.
  - [`apps/api/src/integration-cleanup.test.ts`](file:///F:/saved-resources/apps/api/src/integration-cleanup.test.ts): extended guard-wiring checks to cover `intelligence.integration.test.ts`, `scripts/eval-retrieval.mjs`, and `tests/e2e/stage16.spec.ts`.
- **Verification:** `integration-cleanup.test.ts` (`7/7` × 5 consecutive runs), `intelligence.integration.test.ts` (`3/3` × 5 consecutive runs + full integration suite), `eval-retrieval.mjs` (exit code `0`).

### FIX-S16R-02 (MEDIUM) — Owner-Scoped Related-Resource Cache Invalidation

- **Changes:**
  - [`apps/web/src/lib/query-keys.ts`](file:///F:/saved-resources/apps/web/src/lib/query-keys.ts): added `relatedResourcesPrefix(userId)`.
  - [`apps/web/src/lib/related-invalidation.ts`](file:///F:/saved-resources/apps/web/src/lib/related-invalidation.ts): centralized non-blocking `invalidateRelatedResources(queryClient, userId, resourceId?)` scoped strictly to the target owner's cache keys (never clears another user's cache).
  - Wired `void invalidateRelatedResources(queryClient, userId)` into all 7 mutation surfaces: `ResourceDetailPage.tsx` (update/delete + passes `extractionStatus`), `SaveResourcePage.tsx` (create), `EditResourcePage.tsx` (edit), `LibraryPage.tsx` (archive/restore/delete/bulk), `DictionaryPages.tsx` (rename/delete), `DashboardPage.tsx` (status/quick-save), and `EnrichmentPanel.tsx` (apply suggestion).
- **Verification:** Unit regression in [`apps/web/src/stage16.test.tsx`](file:///F:/saved-resources/apps/web/src/stage16.test.tsx) (`alice` invalidated, `bob` untouched; extraction transition `processing` → `extracted` refreshes once) and real-browser archive-to-empty-state refresh in [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts).

### FIX-S16R-03 (MEDIUM) — Pure Runtime Guard, Cancellation, Session Binding & `no-store`

- **Changes:**
  - [`apps/web/src/lib/response-guards.ts`](file:///F:/saved-resources/apps/web/src/lib/response-guards.ts): added pure Zod-free `isRelatedResourcesResponse(value, expectedSourceId?)` validating envelope, source ID match, method, UUIDs, unique allowed reasons, finite positive score, `<= 10` items, non-self reference, nullable UUID `categoryId`, ISO `updatedAt`, and Unicode code-point title length (`<= 300`).
  - [`apps/web/src/lib/resources-api.ts`](file:///F:/saved-resources/apps/web/src/lib/resources-api.ts): wired `validate: (value) => isRelatedResourcesResponse(value, resourceId)` into `resourcesApi.getRelatedResources(...)`.
  - [`apps/web/src/components/resources/RelatedResourcesPanel.tsx`](file:///F:/saved-resources/apps/web/src/components/resources/RelatedResourcesPanel.tsx): forwards `AbortSignal` and `captureExpectedAuthContext()`, discards delayed cross-session responses via `isCurrentSession(...)`, skips retries on `400/401/403/404/409/INVALID_RESPONSE`, triggers `handleAuthExpiry` on `401`, refreshes once on extraction completion, adds `role="status"` on loading skeleton, and uses `min-w-0 break-words [overflow-wrap:anywhere]` for `320px` wrapping.
  - [`apps/api/src/resources-routes.ts`](file:///F:/saved-resources/apps/api/src/resources-routes.ts): added `reply.header("cache-control", "no-store")` on `GET /api/resources/:resourceId/related`.
- **Verification:** `stage16.test.tsx` (`8/8` × 5 consecutive runs, checking `AbortSignal`, `x-sr-expected-user-id`, `x-sr-expected-session-id`, malformed response error state, `401` expiry redirect, delayed cross-session discard, Unicode limits, and extraction transition); `intelligence.integration.test.ts` confirms `cache-control: no-store` and `409 SESSION_CONTEXT_MISMATCH`; production bundle leak scan on `apps/web/dist/assets/index-*.js` confirmed **`0`** leaks (`zod`, `node-pg-migrate`, `@saved-resources/database`, `pg-protocol`, `pg-pool`, `PoolClient`, `withUserTransaction`, `createVerifiedTestDbGuard`).

### FIX-S16R-04 (MEDIUM) — Bracket-Aware Hostname Matching & Snapshot Consistency

- **Changes:**
  - [`packages/database/src/related-resources-repo.ts`](file:///F:/saved-resources/packages/database/src/related-resources-repo.ts): added exported `extractNormalizedHostname(normalisedUrl)` and bracket-aware SQL `buildHostnameSql()` handling domains, single leading `www.` stripping (non-IP domains only), ports on IPv4/domains, punycode IDNs, and bracketed IPv6 literals (`[2001:db8::1]:8443` → `[2001:db8::1]`) without prefix collisions; wrapped both SELECT statements inside `withUserTransaction(..., { isolationLevel: "REPEATABLE READ", readOnly: true })`; corrected docstrings (2 SELECT statements, account-private metadata processed locally, personal notes excluded).
- **Verification:** `intelligence.integration.test.ts` tests `extractNormalizedHostname`, real PostgreSQL bracketed IPv6 matching/non-collision (`[2001:db8::1]:8443` matches `:9000`, rejects `[2001:db8::2]`), and IDN punycode `www.` matching. `eval-retrieval.mjs` confirms `ipv6FalsePositives: 0` at both 100 and 1,000 rows.

## 3. Additional Deliverables Completed

- **Retrieval evaluation threshold enforcement:** `scripts/eval-retrieval.mjs` enforces `THRESHOLDS` programmatically and exits non-zero on failure. During verification, the harness caught shared `"Endpoint"` text in the initial IPv6 fixture and exited non-zero (`ipv6FalsePositives=1 > 0`); after updating to disjoint fixture text (`"Alpha Telemetry Summary"` vs `"Beta Inventory Ledger"`), all thresholds pass (`passed: true`, exit code `0`).
- **Real browser Stage 16 E2E + axe:** [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts) passed cleanly (`1/1`, `5.6s` in full E2E suite) covering desktop and `320px` mobile viewports, long Unicode/emoji titles, long hostname truncation, 4 reason badges, keyboard `Enter` navigation, archive refresh to empty state, zero horizontal overflow, and zero axe violations. Both screenshots visually inspected:
  - [`01-desktop-related-resources.png`](file:///F:/saved-resources/docs/stages/stage-16/screenshots/01-desktop-related-resources.png)
  - [`02-mobile-320-related-resources.png`](file:///F:/saved-resources/docs/stages/stage-16/screenshots/02-mobile-320-related-resources.png)
- **Docs & roadmap accuracy:** Updated `ADR-0024`, Stage 16 docs `04`–`12`, added official provider documentation URLs to `04-provider-and-zero-cost-assessment.md`, fixed stale roadmap statuses for Stages 08–13 & 13.1 using verified `origin/main` merge SHAs (`bc0246a`, `6540d51`, `720b6f5`, `6a1b538`, `0f17b8b`, `d8dc78e`, `d04bae7`) while preserving Stages 14 & 15 as `DEFERRED`.
- **Review archive:** Extended `scripts/review-archive.mjs` with `--stage 16-r` requiring this report, `related-invalidation.ts`, `response-guards.ts`, `tests/e2e/stage16.spec.ts`, and both Stage 16 screenshots.
