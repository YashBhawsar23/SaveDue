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
