# 14 — Stage 09-R Final Targeted Privacy Corrections

## 1. Root Causes & Corrections

### A. Redirect Query-Consent Privacy (`apps/worker/src/extraction/fetcher.ts`)

- **Root cause:** Redirect handling compared `nextSearch === initialQuerySearch` without verifying `nextParsed.origin === initialOrigin`, and re-read `options.allowQueryParams` on every hop instead of revoking consent permanently after crossing another origin.
- **Correction:**
  - Capture `initialOrigin` and `initialQuerySearch` from `initialUrl`.
  - Initialize `canCarryQueryConsent = options.allowQueryParams === true && initialOrigin.length > 0 && initialQuerySearch.length > 0`.
  - On every redirect hop: permanently set `canCarryQueryConsent = false` if `nextParsed.origin !== initialOrigin`.
  - If `nextSearch.length > 0`, require `canCarryQueryConsent && nextParsed.origin === initialOrigin && nextSearch === initialQuerySearch`; otherwise fail immediately with `UNSAFE_REDIRECT` **before** pacing or opening any outbound request to the unauthorised destination.
  - Preserve safe queryless redirects (`queryConsent = false`) and permissible same-origin redirects keeping the identical query string.

### B. Stale Frontend Consent Confirmation (`apps/web/src/pages/ResourceDetailPage.tsx`)

- **Root cause:** The query-consent modal used a boolean (`confirmQueryExtract`) and read live `resource.normalisedUrl`, `resource.version`, and `sessionGeneration` when the user clicked confirm.
- **Correction:**
  - Replace the boolean with a captured `queryConsentSnapshot` (`{ resourceId, normalisedUrl, version, sessionGeneration }`) recorded when the dialog opens.
  - Derive `isQueryConsentSnapshotValid` comparing all snapshot fields against the active resource, URL, version, and session generation.
  - Close the dialog immediately if any field changes (using derived state rather than cascading `setState` in `useEffect`), display a clear stale-confirmation warning when in the same resource/session context, and require fresh explicit confirmation.
  - Pass `input.resourceId`, `queryConsentSnapshot.normalisedUrl`, `queryConsentSnapshot.version`, and `queryConsentSnapshot.sessionGeneration` to `extractMutation.mutate`, re-validating inside `onConfirm` before submitting.

## 2. Files Modified

- `apps/worker/src/extraction/fetcher.ts`
- `apps/worker/src/extraction/fetcher.test.ts`
- `apps/web/src/pages/ResourceDetailPage.tsx`
- `apps/web/src/stage09.test.tsx`
- `scripts/review-archive.mjs` (`--stage 09-r2`)
- `docs/stages/stage-09/10-verification-report.md`
- `docs/stages/stage-09/11-requirements-traceability.md`
- `docs/stages/stage-09/14-final-privacy-corrections.md`

## 3. Regression Tests Added

- `apps/worker/src/extraction/fetcher.test.ts`:
  - Identical query parameters on a different origin rejected with `UNSAFE_REDIRECT` and zero requests to the foreign origin.
  - Changed query parameters on the same origin rejected with `UNSAFE_REDIRECT` and zero requests to the target path.
  - Permissible same-origin redirect preserving identical query string succeeds.
  - Safe queryless cross-origin redirect succeeds (`hadQueryParams: false`).
  - Multi-hop bounce (`originA?page=1` → `originB/clean` → `originA?page=1`) permanently revokes consent and sends zero requests to the bounced destination.
- `apps/web/src/stage09.test.tsx`:
  - Cancel leaves zero extraction requests.
  - Updating cached resource URL/version while dialog is open invalidates and closes dialog with warning and zero requests.
  - Changing authenticated `sessionGeneration` while dialog is open invalidates and closes dialog with zero requests.
  - Fresh explicit confirmation submits only the newly reviewed snapshot (`expectedUrl`, `expectedVersion`).

## 4. Verification Summary

- Focused tests (`fetcher.test.ts` `9/9`, `stage09.test.tsx` `3/3`): **PASS** (`12/12`)
- Standard `npm run check`: **PASS** (`format:check`, `lint`, `typecheck`, **`33/33` unit files / `273/273` tests**, all 5 workspace builds)
- `npm run test:integration`: **PASS** (**`14/14` suites, `76/76` tests**)
- `npm run test:e2e`: **PASS** (**`5/5` Playwright specs**, `1.6m`)
- `npm audit --audit-level=low`: **PASS** (`0` vulnerabilities)
- `git diff --check` & `git diff --cached --check`: **PASS**
- Migrations `0001`–`0010`: **Unchanged** (no `0011` introduced)
- Prior `0001`–`0010` fresh disposable DB drill: **PASS** (recorded in `10-verification-report.md` and `13-independent-review-remediation.md`)

## 5. Remaining Limitations

- Remote Linux GitHub Actions CI (`S9-33`) has not yet run (no push authorized).
- Live public-internet fetches remain disabled in automated tests.
- Process-local host pacer coordinates within a single worker process only (`NFR-COST-001` zero-Redis constraint).
- `extractionStatus` is currently an API filter without a dedicated UI dropdown in `SearchFilterBar`.
