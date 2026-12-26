# Stage 16-R2 — Final Consistency Corrections

**Date:** 2026-12-26
**Repository:** `F:\saved-resources` (`feature-testing`, approved `origin/main` baseline `d04bae7`)
**Runtime:** Node.js `26.15.1` · PostgreSQL `18.6` (isolated local instance) · Playwright Chromium

## 1. Summary

All four Stage 16-R2 final targeted corrections are complete and verified under standard test configurations (no inflated global timeouts, no hidden retries, no weakened assertions, zero new dependencies, zero new migrations `0001`–`0014`).

## 2. Targeted Corrections

### 1. Owner-scoped cache invalidation on extraction completion

- **File:** [`apps/web/src/components/resources/RelatedResourcesPanel.tsx`](file:///F:/saved-resources/apps/web/src/components/resources/RelatedResourcesPanel.tsx)
- Changed extraction transition invalidation (`queued`/`processing` → `extracted`/`limited`) from single-resource `invalidateRelatedResources(queryClient, userId, resourceId)` to owner-scoped prefix `invalidateRelatedResources(queryClient, userId)`.
- Rationale: a resource whose extracted metadata changes may also appear as a candidate in other cached recommendation lists belonging to the same account.
- **Verification:** Regression test in [`apps/web/src/stage16.test.tsx`](file:///F:/saved-resources/apps/web/src/stage16.test.tsx) confirms another cached source resource for `user-alice` is invalidated while `user-bob`'s cache remains untouched.

### 2. Originating-session protection inside `queryFn`

- **File:** [`apps/web/src/components/resources/RelatedResourcesPanel.tsx`](file:///F:/saved-resources/apps/web/src/components/resources/RelatedResourcesPanel.tsx)
- Removed the `useEffect` calling `handleAuthExpiry(relatedQuery.error, sessionGeneration)` and moved auth-expiry handling directly inside `queryFn` using `capturedGen`, `capturedUser`, and `capturedSession` captured when the request started (matching Stage 13 `DashboardPage.tsx` pattern).
- Checks `isCurrentSession(capturedGen, capturedUser, capturedSession)` **before** acting on either successful or failed responses.
- Never retries `AbortError`, `REQUEST_ABORTED`, `STALE_SESSION_CONTEXT`, `INVALID_RESPONSE`, `400`, `401`, `403`, `404`, `409`, or `429`.
- Treats cancelled/stale-session abort errors as non-error loading state instead of rendering the error `<Alert>`.
- **Verification:** Deterministic tests in [`apps/web/src/stage16.test.tsx`](file:///F:/saved-resources/apps/web/src/stage16.test.tsx) (`9/9`) cover:
  - Current-session `401` (mirrors real `AuthProvider.clearAccount()`, clears & redirects exactly once).
  - Delayed previous-session `401` (does not clear or redirect the active session).
  - Delayed previous-session `200` / session transition while pending (does not render stale data).
  - Request cancellation (`AbortError`) — 1 fetch call, no retry, no error alert.
  - HTTP `429` — 1 fetch call, no retry.

### 3. Client-side SPA history regression evidence

- **File:** [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts)
- Replaced `page.goto()` after archiving the related resource with client-side browser history (`page.goBack()` / `page.goForward()`).
- Sets `window.__s16SpaAlive = true` before navigating away and asserts it remains `true` after **both**:
  - Archive → `page.goBack()` → cached suggestion disappears (empty state visible) without reloading the SPA.
  - `page.goForward()` → Restore → `page.goBack()` → suggestion reappears cleanly without reloading the SPA.
- **Verification:** Passed in full `npm run test:e2e` (`5.5s`) and standalone (`7.4s`).

### 4. Explicit verification of the checked-out migration client

- **Files:**
  - [`apps/api/src/intelligence.integration.test.ts`](file:///F:/saved-resources/apps/api/src/intelligence.integration.test.ts)
  - [`scripts/eval-retrieval.mjs`](file:///F:/saved-resources/scripts/eval-retrieval.mjs)
  - [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts)
- All three now call `verifyConnectedDatabaseIdentity(migClient, { expectedDatabase: expectedMigration.database, expectedRole: expectedMigration.username, requireRestricted: true })` on the **exact checked-out `PoolClient`** immediately before invoking `runMigrationsUp({ dbClient: migClient })`, preserving `createVerifiedTestDbGuard()`.

## 3. Clean Full Verification Results

- `npm run check`: **PASS** — `prettier --check .`, `eslint .` (0 errors, 0 warnings), `typecheck` (5 workspaces), **46/46 unit files, 345/345 tests** (`74.64s`), `vite build` (`1.96s`, `index-D5QrE1y1.js` `607.76 kB` / `164.26 kB` gzip).
- `npm audit --audit-level=low`: **PASS** — **0 vulnerabilities**.
- Production bundle leak scan (`index-D5QrE1y1.js`): **PASS** — **0 leaks**.
- `node scripts/eval-retrieval.mjs`: **PASS** — `passed: true`, exit `0`, `0` foreign leaks, `0` IPv6 FP, `keywordOnlyMatched: true`, exact R@5/MRR `1.000`, related R@5/MRR `1.000` (`45.42 ms` / `153.10 ms`).
- `npm run test:integration`: **PASS** — **21/21 files, 113/113 tests** (`295.49s`, exit `0` — including `stage03r2.integration.test.ts` `6/6` and `intelligence.integration.test.ts` `3/3`).
- `npm run test:e2e`: **PASS** — **11/11 tests** (`3.5m`, exit `0` — including `auth.spec.ts` `33.4s` and `stage16.spec.ts` `5.5s`).
- `git diff --check` & `git diff --cached --check`: **PASS** — clean.
- Note: Historical Stage 03, 06, 07, and 13.1 screenshots regenerated during full E2E were restored via `git checkout --`.
