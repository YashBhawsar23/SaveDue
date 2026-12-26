# Stage 13-R2 — Final Validation, Notification Cache, and Session-Generation Corrections

## 1. Objective & Status

Complete the final three focused corrections identified after Stage 13-R independent review without redesigning the dashboard, modifying migrations `0001`–`0014`, adding dependencies, or beginning Stage 13.1 / Stage 14.

- **Status:** **READY FOR FINAL STAGE 13-R2 APPROVAL**
- **Branch:** `feature-testing` (uncommitted; zero commits, pushes, merges, or deployments performed)
- **Approved Stage 12 `main` baseline:** `0f17b8b`
- **Preserved archives:** `F:\saved-resources-stage-13-review.zip`, `F:\saved-resources-stage-13-r-review.zip`
- **Stage 13-R2 archive:** `F:\saved-resources-stage-13-r2-review.zip`

## 2. Corrections & Reproduction Evidence

### 2.1 Unicode Code-Point Validation Compatibility

- **Independent reproduction (pre-fix):**
  - `const cat41 = "📚".repeat(41)` has UTF-16 `.length === 82`, `countCodePoints === 41`, and passes `dictionaryName(cat41, "categories") !== null`.
  - `const notif130 = "📚".repeat(130)` has UTF-16 `.length === 260` and `countCodePoints === 130` (within PostgreSQL `char_length <= 240`).
  - Zod v4 `dashboardResponseSchema.safeParse` accepted both (`true`), whereas the frontend guard `apps/web/src/lib/dashboard-api.ts` checked UTF-16 `value.length <= maxLen`, rejecting valid supplementary Unicode category names (`82 > 80`) and notification titles (`260 > 240`).
- **Corrections:**
  - `packages/shared/src/dashboard.ts`: reused `CATEGORY_NAME_MAX`, `RESOURCE_TITLE_MAX_LENGTH`, `NOTIFICATION_LIMITS.MAX_TITLE_LENGTH`, and `countCodePoints` with explicit `codePointMaxString(max)` / `nullableCodePointMaxString(max)` refinements (`s.length <= max * 2 && countCodePoints(s) <= max`).
  - `apps/web/src/lib/dashboard-api.ts`: reused the same domain constants and `countCodePoints` in browser-safe `isNonEmptyCodePoints` / `isNullableCodePoints` across `recentResources`, `favourites`, `inboxResources`, `processing.items`, nested `overdueReminders`/`upcomingReminders` resource previews, and `notifications.title`.
- **Regression tests:** Added code-point boundary tests in `packages/shared/src/dashboard.test.ts` and `apps/web/src/stage13.test.tsx` (accepting 41/80-code-point categories, 130/240-code-point notification titles, and 300-code-point titles; rejecting 81/241 over-limit values; rendering valid Unicode category and notification title inside `DashboardPage`).

### 2.2 Notification Cache Consistency (Archive / Restore)

- **Root cause:** Archiving or restoring resources changes `notification.resourceStatus` (`"active"` ↔ `"archived"`), but `DashboardPage.tsx` and `LibraryPage.tsx` did not invalidate `queryKeys.notifications(userId)` on status mutations or bulk archive/restore actions.
- **Corrections:**
  - `apps/web/src/pages/DashboardPage.tsx`: invalidate `queryKeys.notifications(userId)` whenever `vars.patch.status !== undefined`.
  - `apps/web/src/pages/LibraryPage.tsx`: invalidate `queryKeys.notifications(userId)` on single-row status patches and fire-and-forget on bulk `archive`/`restore` (preserving non-blocking bulk toolbar UX when `/api/notifications/unread-count` retries on transient failures, as caught by `apps/web/src/stage06r2.test.tsx:833`).
  - `apps/web/src/pages/ResourceDetailPage.tsx` already invalidated `notifications(userId)` from Stage 13-R.
- **Regression test:** Added archive-from-Dashboard test in `apps/web/src/stage13.test.tsx` verifying `notifications`, `reminders`, and `dashboard` invalidations fire.

### 2.3 Session-Generation Consistency

- **Root cause:** `DashboardPage.tsx` used a `useEffect` on `dashboardQuery.isError` that recaptured `captureExpectedAuthContext()` at error-handling time instead of using the session generation active when the request originated, risking a delayed `401` affecting a newer session.
- **Corrections:** Removed the error-handling `useEffect` and moved `handleAuthExpiry(apiError, capturedGen)` directly inside `dashboardQuery.queryFn`, using the originating `capturedGen` captured before `await dashboardApi.get(signal)` and gated by `isCurrentSession(capturedGen)`.
- **Regression test:** Added delayed `401` test in `apps/web/src/stage13.test.tsx` confirming an invalidated session generation cannot invoke `clearAccount` or `navigate("/sign-in")`.

## 3. Verification Results

All final verification commands ran with exit code `0` against Node.js 26.15.1 and isolated PostgreSQL 18.6 (`127.0.0.1:55432`):

| Check                                                                        | Result                                                          |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Focused suites (`dashboard.test.ts`, `stage13.test.tsx`)                     | **PASS** (`2/2` files, `16/16` tests)                           |
| `stage06r2.test.tsx` (after non-blocking bulk notification invalidation fix) | **PASS** (`11/11` tests)                                        |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`)       | **PASS** (`43/43` files, `328/328` tests)                       |
| `npm audit --audit-level=low`                                                | **PASS** (`0` vulnerabilities)                                  |
| `npm run test:integration`                                                   | **PASS** (`20/20` files, `110/110` tests, `248.87s`)            |
| `npm run test:e2e`                                                           | **PASS** (`9/9` specs, `2.9m`, incl. `stage13.spec.ts` `15.1s`) |
| `git diff --check` / `git diff --cached --check`                             | **PASS**                                                        |
| Migrations integrity (`packages/database/migrations/`)                       | **PASS** (empty diff; `0001`–`0014` untouched)                  |

### Production Web Bundle Impact (vs Stage 13-R)

- `dist/assets/index-B3lrWkVF.js`: `542.54 kB` raw / `147.12 kB` gzip (`+0.76 kB` raw / `+0.26 kB` gzip vs Stage 13-R `541.78 kB` / `146.86 kB` gzip).
- `dist/assets/index-DR746fS1.css`: `34.08 kB` raw / `7.10 kB` gzip (unchanged).
- Pre-existing Vite `> 500 kB` chunk warning remains deferred to Stage 18.

## 4. Remaining Limitations

- **Remote CI pending:** Stage 13-R2 is uncommitted and has not been pushed.
- **No database/concurrency changes:** Existing Stage 13-R 5× integration repeat and benchmark results remain applicable.
- **Pre-existing Vite `> 500 kB` notice:** Route-level code splitting remains scheduled for Stage 18.
- **Deferred roadmap items:** Bookmark imports (Stage 14) and Browser Extension (Stage 15) remain deferred; CSV/JSON export and full account-data export remain within future release scope.
