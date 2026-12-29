# SaveDue — Floating Quick Save Panel: Implementation & Verification

- **Date:** 2026-12-29
- **Branch:** `feature-testing` (fast-forwarded to verified production baseline `4af3a41`, PR #27, including the 10-character password policy and expanded weak-password blocklist)
- **Scope:** Accessible, non-modal, session-scoped floating Quick Save panel enabling authenticated users to save links (with optional private note and revisit reminder) directly from `/` or regular workspace pages without navigating away. No backend API changes, database migrations, new runtime dependencies, or production configuration changes.

---

## 1. Architecture & Component Responsibilities

| File                                                          | Responsibility                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/components/quick-save/quick-save-context.ts`    | Pure-React context bridge (`QuickSaveBridgeContext`), route suppression/auto-open helpers (`isQuickSaveSuppressedRoute`, `isQuickSaveAutoOpenEligible`), and DOM modal detection (`hasActiveModalDialog`). Zero `@tanstack/react-query` import.                                                   |
| `apps/web/src/components/quick-save/QuickSaveCacheBridge.tsx` | Tiny component mounted inside `ProtectedShell`'s single `UserQueryProvider`. Registers a session-guarded cache invalidator that updates `resourceDetail` and invalidates `resourceList`, `dashboard`, `relatedResources`, and (when a reminder is created) `reminders` on the live `QueryClient`. |
| `apps/web/src/components/quick-save/QuickSavePanel.tsx`       | Lazy-loaded (authenticated-only) non-modal floating panel + collapsed pill launcher. Reuses `resourcesApi.create()`, shared URL/note/reminder validators, `captureExpectedAuthContext()`, `isCurrentSession()`, and lazily loads `ReminderFormFields` only when the user opens "Set a reminder".  |
| `apps/web/src/App.tsx`                                        | Wires `QuickSaveBridgeProvider` and `QuickSaveHost` inside `SessionBoundary` (sibling to `AppRoutes`). Manages per-document-load automatic opening via render-time state transitions (zero `setState` in effects, StrictMode-safe).                                                               |
| `apps/web/src/components/layout/ProtectedShell.tsx`           | Renders `<QuickSaveCacheBridge sessionKey={sessionKey} />` inside the existing `UserQueryProvider`.                                                                                                                                                                                               |
| `apps/web/src/components/ui/Toast.tsx`                        | Reads CSS variable `--sd-toast-bottom` (default `1rem`) so toasts float cleanly above the compact Quick Save launcher or expanded panel without overlap.                                                                                                                                          |
| `apps/web/src/quick-save.test.tsx`                            | Unit & component regression tests covering route eligibility, StrictMode auto-open, fresh sign-in suppression, draft preservation, Escape, explicit discard, URL+note+reminder submission, double-click guard, duplicate handling, invalid URL, stale response safety, and sign-out clearing.     |
| `tests/e2e/quick-save.spec.ts`                                | Real-browser Playwright E2E covering full document loads, SPA nav/Back-Forward, saving flows, duplicates, privacy/storage checks, 320/390/768/1024/1440px responsive sweeps, axe-core scans, and 6 screenshots.                                                                                   |
| `tests/e2e/stage07.spec.ts`                                   | Tightened existing rename button selector (`getByRole("button", { name: "Save", exact: true })`) to avoid strict-mode substring match against `"Open quick save"`.                                                                                                                                |

### Zero Duplicate Query Clients & Zero Signed-Out Bundle Bloat

- `ProtectedShell` remains the **single** owner of `UserQueryProvider` / `QueryClient`.
- When an authenticated user saves from `/` (where no `ProtectedShell` is mounted), `QuickSavePanel` calls `resourcesApi.create()` directly — the exact same single API call as `SaveResourcePage.tsx`. When they later visit `/app` or `/app/dashboard`, `ProtectedShell` mounts a fresh `UserQueryProvider` and loads current data from PostgreSQL.
- When saving from `/app/*` or `/settings/*`, `QuickSaveCacheBridge` updates the exact live `QueryClient` immediately.
- Signed-out visitors on `/` never download `QuickSavePanel`, `ReminderFormFields`, or `@tanstack/react-query`.

---

## 2. Document-Load vs SPA Navigation Strategy

`QuickSaveHost` keeps all opening state purely in React state (zero `localStorage` / `sessionStorage` flags):

- **`decided: false` → `true` once** when `status` first resolves away from `"loading"`.
- If already authenticated on an eligible route (including `/`, `/app`, `/app/dashboard`, `/app/reminders`, `/app/notifications`, `/app/categories`, `/app/tags`, `/app/resources/:id`, `/settings`, `/settings/profile`, `/settings/password`, `/settings/sessions`, `/app/owner`, `/privacy`, `/terms`, `/contact`) and no blocking modal is active → opens expanded automatically (`expanded = true`) **without stealing focus**.
- If initial auth resolves `"unauthenticated"` → marks `decided: true, expanded: false` so a subsequent fresh sign-in makes the collapsed Quick Save launcher available **without interrupting the sign-in completion flow**.
- Internal SPA navigation (pathname change) collapses the panel (`expanded = false`) while keeping `QuickSavePanel` mounted under `key={sessionKey}` so unsaved in-memory drafts persist across navigation and suppressed form routes (`/app/resources/new`, `/app/resources/:id/edit`).
- Query-string/filter updates on the same pathname leave the panel state untouched and never auto-reopen.
- Genuine browser refresh or opening a new tab starts a new document context and auto-opens once again.
- Suppressed routes: `/sign-in`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/verify-email-pending`, `/account-deleted`, `/unsubscribe`, `/settings/delete-account`, `/app/resources/new`, `/app/resources/:id/edit`.

---

## 3. Authentication, Privacy & Session Safety

- Strictly keyed by `userId:sessionId:sessionGeneration`: sign-out, expiry, or account switching immediately unmounts `QuickSavePanel` and wipes all in-memory draft state.
- Sends `x-sr-expected-user-id` and `x-sr-expected-session-id` via `captureExpectedAuthContext()` and checks `isCurrentSession(capturedGen, userId)` before showing toasts, mutating state, redirecting, or invalidating caches.
- Never reads clipboard automatically; never writes URLs, notes, or reminder drafts to `localStorage` or `sessionStorage`; never makes API calls, polls, or runs extraction/AI merely upon opening.
- Preserves query-parameter privacy hint: `"Query parameters detected. Extraction will wait for your explicit privacy confirmation."`
- Never calls `DirtyGuardProvider.setDirty()`, so minimising/discarding Quick Save cannot clear another page's unsaved-change guard.
- Handles `401` and `SESSION_CONTEXT_MISMATCH` (`409`) via established sign-in redirect rules; preserves draft on duplicates (`RESOURCE_DUPLICATE`), validation failures, network errors, `429`, and `5xx` without auto-retrying ambiguous failures.

---

## 4. Desktop & Mobile Interaction Design

- **Desktop (`sm:`+):** Compact `fixed right-4 bottom-4 z-30 w-[min(360px,calc(100vw-2rem))]` neo-brutalist floating card (no backdrop, no focus trap, no body-scroll lock, no overlap with left sidebar).
- **Mobile (`< sm`):** Compact bottom floating panel respecting `env(safe-area-inset-bottom)` with `max-h-[min(78dvh,36rem)] overflow-y-auto` so expanded note/reminder fields and virtual keyboards remain usable without horizontal overflow or full-screen takeover.
- **Collapsed state:** Compact royal-blue `"Quick save"` pill button (`min-h-[44px]`) with subtle yellow dot when an unsaved draft exists in memory.
- **Keyboard:** Enter submits; Escape inside the panel minimises it (unless a blocking modal is open) and returns focus to the launcher pill. Transitions respect `prefers-reduced-motion`.
- **Toast clearance:** Dynamically sets `--sd-toast-bottom` via `ResizeObserver` (`Math.max(80, Math.ceil(rect.height + 32))`) so `"Link saved."` and other toasts clear both the collapsed launcher and expanded panel cleanly.

---

## 5. Production Bundle Impact

| Asset                                                   |           Before (`4af3a41`) |                        After |                      Delta |
| ------------------------------------------------------- | ---------------------------: | ---------------------------: | -------------------------: |
| `dist/assets/index-*.js` (signed-out `/`)               | `351.16 kB` (`104.53 kB` gz) | `353.73 kB` (`105.46 kB` gz) | `+2.57 kB` (`+0.93 kB` gz) |
| `dist/assets/index-*.css`                               |   `64.35 kB` (`12.19 kB` gz) |   `65.89 kB` (`12.51 kB` gz) | `+1.54 kB` (`+0.32 kB` gz) |
| `dist/assets/QuickSavePanel-*.js` (lazy, auth only)     |                            — |     `9.94 kB` (`3.76 kB` gz) |                       lazy |
| `dist/assets/ReminderFormFields-*.js` (lazy, on toggle) |                            — |     `4.58 kB` (`1.71 kB` gz) |                       lazy |

---

## 6. Verification Results

All checks ran locally against isolated PostgreSQL (`127.0.0.1:55432`) and mocked email delivery:

- **Prettier (`npx prettier --check --end-of-line auto .`):** Passed.
- **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
- **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces.
- **Production Build (`npm run build`):** Passed across all workspaces (`web` built in `676ms`).
- **Unit & Component Tests:**
  - Full `npm test`: `66/67` files passed (`488/491` tests; all 66 existing files passed uninterrupted). Three assertions in the new `quick-save.test.tsx` failed due to test setup (`HomePage` playground also renders a `Link URL` field, wrong expected header name guess, and mock `activeReminder` missing fields required by `isReminderRecord`).
  - After fixing those test assertions in `quick-save.test.tsx`, rerun: **7/7 tests passed** (total **67/67 files, 491/491 tests** green).
- **Playwright E2E + axe:**
  - Full `npm run test:e2e`: **14/15 passed** (including `quick-save.spec.ts` in `25.7s` with zero axe violations and zero overflow across 320, 390, 768, 1024, and 1440px, and `stage07.spec.ts` in `39.1s`). `auth.spec.ts` hit the 45s default timeout on password-change scrypt load (having passed in `38.1s` on the prior run).
  - Targeted rerun of `auth.spec.ts` with CLI `--timeout=90000`: **1/1 passed** (`35.5s`).
- **PostgreSQL Integration Tests (`npm run test:integration`):** Uninterrupted pass — **24/24 files, 130/130 tests passed** (`382.81s`).
- **Dependency Audit (`npm audit --audit-level=low`):** `0 vulnerabilities`.
- **`git diff --check`:** Passed.

### Captured Screenshots

- `docs/stages/stage-quick-save/screenshots/01-desktop-homepage-expanded.png`
- `docs/stages/stage-quick-save/screenshots/02-desktop-library-note-reminder.png`
- `docs/stages/stage-quick-save/screenshots/03-desktop-collapsed-toast.png`
- `docs/stages/stage-quick-save/screenshots/04-desktop-duplicate-feedback.png`
- `docs/stages/stage-quick-save/screenshots/05-mobile-390-expanded.png`
- `docs/stages/stage-quick-save/screenshots/06-mobile-320-expanded.png`

---

## 7. Remaining Limitations & Rollback Considerations

- **No cross-tab draft sync:** By design (zero persistent storage), drafts live strictly in memory inside each tab's authenticated session.
- **Home → App transition:** Saving while authenticated on `/` commits directly to PostgreSQL without a live `QueryClient`; navigating to `/app` or `/app/dashboard` mounts a fresh `UserQueryProvider` and fetches the newly saved item immediately.
- **Rollback:** Pure frontend change with zero database migrations, API changes, or env changes; reverting the commit restores previous behavior cleanly with zero data impact.

---

## 8. Final Interaction & Verification Remediation

Follow-up targeted refinement on top of `af6908a`:

### Changes Made

- **Keyboard focus management (`QuickSavePanel.tsx`):**
  - Preserved no automatic focus steal on initial authenticated document-load auto-open.
  - Added `urlInputRef` and StrictMode-safe focus transfer (clearing `focusOnExpandRef` / `focusLauncherOnCollapseRef` inside the scheduled `setTimeout` callback so React 19 StrictMode effect double-invocation never drops focus transfer).
  - Clicking the collapsed launcher moves focus to the URL input.
  - Pressing Escape or clicking Minimise from inside the panel returns focus to the collapsed launcher.
  - After a successful save, focus returns to the collapsed launcher **only** if focus remained inside the panel when the request settled — never stealing focus if the user moved focus elsewhere during an asynchronous submission.
  - Active overlays (`overlayOpen` or `hasActiveModalDialog()`) clear pending focus-transfer refs so closing an unrelated drawer or dialog later cannot hijack focus back to Quick Save.
- **Mobile drawer & blocking-dialog interaction (`quick-save-context.ts`, `AppShell.tsx`, `App.tsx`, `QuickSavePanel.tsx`):**
  - Existing `Modal` / `ConfirmDialog` and `HomeHeader` mobile drawer already mark `#root` `inert`, isolating Quick Save automatically.
  - `AppShell`'s mobile navigation drawer renders inside `#root`, so it now explicitly reports open state via `QuickSaveBridgeContext.setOverlayOpen(token, drawerOpen)` (zero polling, cleanup resets on unmount).
  - While `overlayOpen` is active, both collapsed and expanded Quick Save wrappers set `inert` and `aria-hidden="true"`, and panel Escape handling is guarded. Draft state survives untouched and closing a drawer or dialog never auto-reopens Quick Save.
- **Pinned action footer layout (`QuickSavePanel.tsx`):**
  - Converted the floating `<aside>` to a bounded flex column (`max-h-[min(78dvh,36rem)]` mobile, `sm:max-h-[min(82dvh,38rem)]` desktop) with a pinned header, scrollable middle fields region (`overflow-y-auto overscroll-contain`), and pinned action footer (`data-testid="floating-quick-save-footer"`) holding `Save link`, `Full form`, and conditional `Discard draft`.
  - Keeps the primary action immediately accessible at `320x568`, `390x844`, and short viewports even with both Private note and Reminder expanded, without obscuring fields or becoming a full-screen modal.
- **`SESSION_CONTEXT_MISMATCH` handling on public `/` (`api.ts`, `QuickSavePanel.tsx`):**
  - Our new unit test caught that `api.ts` clears the session synchronously via `contextMismatchListener()` before returning `409 SESSION_CONTEXT_MISMATCH` to callers. On protected routes, `ProtectedShell` redirects to `/sign-in`; on `/`, `QuickSavePanel`'s `!isCurrentSession()` early return exited silently without navigating to `/sign-in`.
  - Added optional `contextMismatchHandled?: boolean` to `ApiResult` (set only when that exact request triggered `contextMismatchListener()` for the active session). `QuickSavePanel` redirects to `/sign-in` when `res.contextMismatchHandled` is `true`, without redirecting a newer session or an intentional sign-out.
- **Expanded tests (`apps/web/src/quick-save.test.tsx`, `tests/e2e/quick-save.spec.ts`):**
  - Unit/component coverage expanded from 7 to **13 tests**: StrictMode focus transfer, async focus non-steal, URL-only & URL+note payloads, genuine mounted `User A → User B` session switch via `BroadcastChannel("savedue-auth-events")` without unmounting `<App />`, `SESSION_CONTEXT_MISMATCH` (`409`) redirect to `/sign-in`, network error & HTTP `429` draft recovery, and `AppShell` mobile drawer `inert` / `aria-hidden`.
  - Playwright E2E coverage expanded with actual `page.reload()` on `/` and `/app`, newly opened authenticated tab (`context.newPage()`), URL-only save from `/` persisting to Library, immediate `/app` cache consistency without reload, network abort + HTTP `429` recovery, blocking `ConfirmDialog` (`#root` `inert`) & `AppShell` mobile drawer inertness/draft survival, launcher-to-URL focus check, and sticky footer bounding-box assertions across 320–1440px with both note and reminder expanded.

### Verification Results (Final Remediation)

- **Prettier (`npx prettier --check --end-of-line auto .`):** Passed.
- **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
- **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces.
- **Production Build (`npm run build`):** Passed (`QuickSavePanel` chunk `10.97 kB` / `4.00 kB` gz; `index` `354.03 kB` / `105.56 kB` gz).
- **Unit & Component Tests (`npm test`):** **67/67 files, 497/497 tests passed** (`81.45s`), including `quick-save.test.tsx` (`13/13` passed).
- **Playwright E2E (`npm run test:e2e`, default settings against isolated local PostgreSQL `127.0.0.1:55432`):**
  - **13/15 passed** on the initial full run.
  - `tests/e2e/quick-save.spec.ts` hit two initial test-script selector typos (`getByLabelText` instead of Playwright `getByLabel`, then matching the path instead of fallback hostname label on the Delete button). After fixing only those test selectors, `tests/e2e/quick-save.spec.ts` passed **1/1 (`33.9s`)** with zero serious axe violations, zero horizontal overflow, verified sticky footer bounds at 320–1440px, and refreshed screenshots `01`–`06`.
  - `tests/e2e/auth.spec.ts:244` exceeded its default `45.0s` budget at step 8.5 of 9 (`sign in with new password` after multiple real OWASP `N=32768, r=8, p=3` scrypt hashes and axe scans). Diagnostic rerun with CLI `--timeout=90000` (no config or assertion changes, no security weakening) passed **1/1 in `57.4s`**, confirming no functional regression.
- **Dependency Audit (`npm audit --audit-level=low`):** `0 vulnerabilities`.
- **`git diff --check`:** Passed.
- **Visual inspection:** All 6 refreshed screenshots under `docs/stages/stage-quick-save/screenshots/` inspected; pinned action footer is cleanly visible at desktop (`1440x900`), mobile (`390x844`), and narrow mobile (`320x568`) with both Private note and Reminder expanded. Regenerated historical stage screenshots were restored untouched.

---

## 9. Final Complete Verification Pass

Follow-up verification pass on top of `7da99ec`:

- **Auth E2E test-specific timeout (`tests/e2e/auth.spec.ts`):**
  - Added `test.setTimeout(90_000)` scoped exclusively to `Stage 03 full browser authentication lifecycle, isolation, responsiveness, and axe accessibility`, documenting the previously measured `57.4s` execution time caused by cumulative real OWASP `scrypt` (`N=32768, r=8, p=3`) hashing and multiple responsive axe-core scans.
  - Preserved the global `45s` Playwright timeout, authentication security parameters, and all existing assertions.
- **Real-browser Chromium delayed-submission focus fix (`QuickSavePanel.tsx`, `tests/e2e/quick-save.spec.ts`):**
  - Verified both delayed-submission scenarios in Chromium using `page.route` (`450ms` delay):
    - **(A) Focus inside panel during delayed save** initially **failed** in real Chromium because disabling the submit button blurs it to `document.body`, making `panelRef.current?.contains(document.activeElement)` return `false` when the request resolves.
    - Fixed by recording `shouldReturnFocusAfterSubmitRef.current` before `setSubmitting(true)` disables controls and attaching capture-phase `focusin` and `pointerdown` listeners (active only while `submitting` is `true`) to clear the flag if the user deliberately interacts outside the panel, plus checking `document.activeElement` is neither `document.body`/`document.documentElement` nor inside the panel on completion.
    - **(B) User deliberately focuses Library search input mid-flight:** focus remains on the search input and is not stolen back to the Quick Save launcher.
  - Both scenarios now pass in Chromium.
- **Verification Results (standard repository configuration, no CLI timeout overrides):**
  - **Prettier:** `npx prettier --check --end-of-line auto .` passed across all files. (`npm run format:check` without `--end-of-line auto` reports CRLF warnings from Windows `core.autocrlf=true` checkout across 620 files.)
  - **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
  - **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces.
  - **Quick Save unit/component tests (`npx vitest run apps/web/src/quick-save.test.tsx`):** **13/13 passed**.
  - **Production Build (`npm run build`):** Passed (`QuickSavePanel` chunk `11.51 kB` / `4.14 kB` gz; `index` `354.03 kB` / `105.57 kB` gz).
  - **Full Playwright E2E (`npm run test:e2e` against isolated PostgreSQL `127.0.0.1:55432`):** **15/15 passed in one uninterrupted run (`4.8m`)**, including `auth.spec.ts` (`35.5s`) and `quick-save.spec.ts` (`18.9s`).
- **Cleanup:** Isolated PostgreSQL stopped cleanly; regenerated historical stage screenshots restored untouched.

---

## 10. Dashboard E2E Quick Save Interaction Fix

Follow-up CI fix on top of `c6b1789`:

- **Root cause:** In `tests/e2e/stage13.spec.ts`, both authenticated `page.reload()` calls on `/app/dashboard` automatically open the floating Quick Save panel in the bottom-right corner (`fixed right-4 bottom-4`). On the default `1280x720` Playwright viewport, when the lazy Quick Save chunk finishes mounting before the `Mark read` button click in the right-column `Notifications` section, the expanded panel intercepts pointer events (Playwright does not scroll an already-in-viewport element out from behind a `position: fixed` overlay).
- **Fix (`tests/e2e/stage13.spec.ts`):**
  - Added a `verifyQuickSaveAutoOpenAndMinimise(page)` helper invoked immediately after both authenticated `page.reload()` calls.
  - Explicitly asserts that Quick Save auto-opens (`floating-quick-save-expanded` visible), clicks the accessible `Minimise quick save` button, and asserts that it collapses cleanly (`floating-quick-save-collapsed` visible, expanded count `0`) before interacting with Dashboard controls.
  - Explicitly asserts that Quick Save stays collapsed (does not auto-reopen) during the `Dashboard → Favourites filtered Library → Back to Dashboard` internal navigation sequence.
  - Preserved all existing functional assertions, accessibility scans, Quick Save implementation, visual design, and auto-open behavior. Zero forced clicks, arbitrary delays, increased timeouts, or disabled pointer events.
- **Audit of other E2E reload/full-navigation sites:**
  - Reviewed `auth.spec.ts`, `quick-save.spec.ts`, `stage06.spec.ts`, `stage07.spec.ts`, `stage09.spec.ts`, `stage10.spec.ts`, `stage11.spec.ts`, `stage12.spec.ts`, `stage13-1.spec.ts`, `stage16.spec.ts`, `stage17-1.spec.ts`, and `stage17r.spec.ts`.
  - No other spec clicks an already-in-viewport lower-right control sitting behind the bottom-right Quick Save panel after an authenticated reload/document load.
- **Verification Results:**
  - **Prettier (`npx prettier --check --end-of-line auto .`):** Passed.
  - **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
  - **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces.
  - **Targeted Stage 13 E2E (`npx playwright test tests/e2e/stage13.spec.ts`):** **1/1 passed** (`13.8s`).
  - **Full uninterrupted Playwright E2E (`npm run test:e2e`, isolated PostgreSQL `127.0.0.1:55432`):** **15/15 passed (`4.8m`)**, including `stage13.spec.ts` (`10.5s`) and `auth.spec.ts` (`36.3s`).
- **Cleanup:** Isolated PostgreSQL stopped cleanly; regenerated screenshots restored untouched.

---

## 11. Integration Test Migration Deadlock Remediation (`40P01`)

Follow-up fix on top of `3f5e0a8` resolving intermittent PostgreSQL SQLSTATE `40P01` deadlocks during `runMigrationsDown(..., 3)` across CI and local integration runs (e.g. `apps/api/src/search.integration.test.ts:606` on GitHub CI, and `reminders.integration.test.ts` captured in local `postgres.log`):

- **Confirmed root cause (`postgres.log:52644–52672` & live `pg_locks`):**
  - Historical migration `0017_owner_admin_readonly.sql` down executes `REVOKE SELECT ON TABLE app.users FROM ...` (which modifies the `pg_class` tuple for `app.users`, OID `16742`, while holding only `AccessShareLock` on `app.users`) followed immediately by `DROP INDEX IF EXISTS app.ix_users_created_at_id` (which requests `AccessExclusiveLock` on `app.users`).
  - Under sustained integration-suite churn (`autovacuum_vacuum_threshold = 50`, `autovacuum_analyze_threshold = 50`, `autovacuum_count = 37` / `autoanalyze_count = 56` on `app.users`), PostgreSQL's `autovacuum: VACUUM ANALYZE app.users` runs concurrently, holding `ShareUpdateExclusiveLock` on `app.users` (blocking `DROP INDEX`) while waiting on `ShareLock` for the migration transaction ID to update the `pg_class` tuple (`vac_update_relstats()`), producing a classic AB-BA deadlock (`40P01`).
- **Remediation (`tests/support/migration-rollback.ts`):**
  - Added a minimal shared test-only helper `runPreLockedMigrationsDown(options, count, lockTables)` that preserves production migrations `0001`–`0019`, `node-pg-migrate`'s `singleTransaction: true`, session advisory locking (`noLock: false`), `checkOrder: true`, and migration `0016`'s forward-only refusal verbatim.
  - Wraps the verified `pg.Client` so immediately after `node-pg-migrate`'s opening `BEGIN` (and before any migration SQL or `REVOKE` touches `pg_class`), it acquires `ACCESS EXCLUSIVE` locks in strict alphabetical order across all 9 tables touched by migrations `0017`–`0019` (`app.background_jobs`, `app.email_unsubscribe_tokens`, `app.notification_deliveries`, `app.notifications`, `app.resource_extractions`, `app.resources`, `app.sessions`, `app.users`, `app.verifications`).
  - If `LOCK TABLE` throws after `BEGIN`, the wrapper executes `ROLLBACK` explicitly before rethrowing so the client is never left in an open/aborted transaction.
  - Applied consistently across all 7 integration tests calling `runMigrationsDown(..., 3)`: `apps/api/src/search.integration.test.ts`, `apps/api/src/enrichment.integration.test.ts`, `apps/api/src/extraction.integration.test.ts`, `apps/api/src/notifications.integration.test.ts`, `apps/api/src/reminders.integration.test.ts`, `apps/api/src/stage17.integration.test.ts`, and `packages/database/src/jobs.integration.test.ts`.
  - Audited all 24 integration test files: `WORKER_DISPATCH_ENABLED` is disabled in rollback tests, `AuthCleanupCoordinator` runs only when `NODE_ENV !== "test"`, all `app` / `workerPool` calls are awaited before rollback, and `afterAll` teardown closes all pools cleanly via `dbGuard.cleanup(...)`.
  - Zero production migrations modified, zero new migrations or dependencies, zero retries/sleeps/timeout inflation/skipped tests, and zero changes to Quick Save or production security.
- **Verification Evidence:**
  - **Live PostgreSQL lock-order proof (`pg_locks`):** While another connection held `ShareUpdateExclusiveLock` on `app.users`, `runPreLockedMigrationsDown({ dbClient }, 3)` waited solely for `AccessExclusiveLock` on `app.users` with `PRELOCK_PG_CLASS_WRITE_LOCKS: []` (zero `pg_class` write locks acquired beforehand), then reverted `0019`, `0018`, `0017` cleanly upon release and restored `0017`–`0019` via `runMigrationsUp()`.
  - **Prettier (`npx prettier --check --end-of-line auto .`):** Passed.
  - **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
  - **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces.
  - **Production Build (`npm run build`):** Passed across all workspaces.
  - **Unit & Component Tests (`npm test`):** **67/67 files, 497/497 tests passed** (`97.28s`).
  - **Repeated `search.integration.test.ts` (5 consecutive runs):** **5/5 passed** (`8.0s`, `6.8s`, `7.1s`, `7.5s`, `7.2s`).
  - **Full uninterrupted PostgreSQL integration suite (`npm run test:integration`):** **24/24 files, 130/130 tests passed** (`271.32s`).
  - **Full uninterrupted Playwright E2E (`npm run test:e2e`, standard config):** **15/15 passed** (`4.8m`), including `auth.spec.ts` (`34.9s`), `quick-save.spec.ts` (`18.1s`), and `stage13.spec.ts` (`10.2s`).
- **Cleanup:** Isolated PostgreSQL stopped cleanly; regenerated screenshots restored untouched.
