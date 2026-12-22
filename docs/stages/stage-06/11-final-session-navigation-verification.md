# Stage 06-R2 — Final Session Lifecycle, Navigation and Verification Report

## 1. Scope & Baseline

- **Repository:** `F:\saved-resources` · **Branch:** `feature-testing` (at `50108da`, PR #5 merge of Stage 05 `0c180a7`)
- **Objective:** Close the three remaining targeted gaps identified during independent review of Stage 06-R (`FIX-S6R2-01`, `FIX-S6R2-02`, `FIX-S6R2-03`) without recreating Stage 06, adding dependencies, modifying migrations `0001`–`0005`, committing, pushing, merging, or starting Stage 07.
- **Preserved archives:** `F:\saved-resources-stage-06-review.zip` and `F:\saved-resources-stage-06-r-review.zip` remain untouched.

## 2. Targeted Corrections Completed

### 2.1 `FIX-S6R2-01` — Session lifecycle consistency (High)

- **4.1 Genuine sign-in broadcast (`auth-hooks.ts`, `auth-context.tsx`, `PublicPages.tsx`):**
  - Added optional `refresh({ broadcastOnSignIn?: boolean })`.
  - `SignInPage` now calls `await refresh({ broadcastOnSignIn: true })` so `"signed-in"` is broadcast **only** after `/api/me` succeeds with an authenticated session.
  - Ordinary focus/visibility refreshes and BroadcastChannel receipt refreshes never pass `broadcastOnSignIn`, eliminating broadcast loops.
  - Same-user re-login through `SignInPage` passes `forceNewGeneration: true` so `sessionGeneration` advances even if prior local state was non-null.
  - Graceful no-op fallback when `BroadcastChannel` is unavailable.
- **4.2 Stale `signOut()` completion guard (`auth-context.tsx`, `AppShell.tsx`, `AccountPages.tsx`, `PublicPages.tsx`):**
  - `signOut()` captures `{ opGen, opAccount, expectedCtx, opEpoch }` at invocation and increments `signOutInFlightCountRef`.
  - If `generationRef.current !== opGen || epochRef.current !== opEpoch || res.errorCode === "STALE_SESSION_CONTEXT"` when the request settles, `signOut()` returns **`{ outcome: "stale" }`** with zero state clearing, warning display, navigation, or broadcast.
  - `AppShell`, `AccountOverviewPage`, and `SignInPage` retry handler check `result.outcome === "stale"` and skip `queryClient.clear()`, `navigate("/sign-in")`, and `clearSignOutWarning()` on stale completions.
- **4.3 Strict `401` vs `403`, unconfirmed sign-out lock, and `/api/auth/sign-out` consistency guard (`auth-context.tsx`, `apps/api/src/app.ts`):**
  - Only HTTP `401` is treated as `"already_invalid"`. HTTP `403` (including `FORBIDDEN_ORIGIN`/CSRF rejection), `409 SESSION_CONTEXT_MISMATCH`, `429`, `5xx`, `INVALID_RESPONSE`, and network errors are all treated as `"failed"`.
  - `signOutUnconfirmedRef` suppresses automatic focus/visibility revalidation while a sign-out is unconfirmed (or in flight) so focus events cannot silently resurrect the session or dismiss `signOutWarning`.
  - `lastUnconfirmedSignOutContextRef` preserves the original `{ userId, sessionId }` for explicit sign-out retries after local clearing.
  - Extended optional `x-sr-expected-user-id` / `x-sr-expected-session-id` verification in `apps/api/src/app.ts` to `/api/auth/sign-out` (after origin/CSRF check and before calling Better Auth `auth.handler`). Mismatches against an active shared-cookie session return HTTP `409 SESSION_CONTEXT_MISMATCH` without revoking the newer session. Omitting headers remains backwards compatible.
- **4.4 Dispatch-time expected context capture (`api.ts`, `resources-api.ts`, `organisation-api.ts`, `data-hooks.ts`, `LibraryPage.tsx`, `DictionaryPages.tsx`, `EditResourcePage.tsx`):**
  - `api.ts` keeps `activeSessionGeneration` in lockstep with `AuthProvider`'s `generationRef` via `setExpectedAuthContext(ctx, generation)` and exports `captureExpectedAuthContext()`.
  - `requestJson` rejects stale queued/delayed requests (`errorCode: "STALE_SESSION_CONTEXT"`, `aborted: true`) **before** calling `fetch()` if captured `expectedGeneration` or `expectedContext` no longer matches active state (unless `allowClearedContext: true` is set for unconfirmed sign-out retries).
  - Explicit context-free auth/bootstrap endpoints (`getMe`, `signIn`, `register`, `resendVerification`, `requestPasswordReset`, `resetPassword`) never send expected-context headers.

### 2.2 `FIX-S6R2-02` — Real browser history preservation on dirty navigation (`router.tsx`, `dirty-guard.tsx`, `dirty-guard-hooks.ts`)

- Replaced the `pushState()` workaround on confirmed dirty `popstate` transitions with a `pendingPopRef` + `internalNavKindRef` (`"revert" | "commit" | null`) state machine:
  - On dirty `popstate`: records `{ fromIdx, toIdx, deltaToTarget, targetUrl }` and reverts to `fromIdx` via `window.history.go(fromIdx - toIdx)`.
  - On **Cancel ("Stay on page")**: clears `pendingPopRef` and stays on the existing dirty entry with draft intact.
  - On **Confirm ("Discard changes")**: clears dirty state, sets `internalNavKindRef = "commit"`, and calls **`window.history.go(deltaToTarget)`** to complete the **original** Back/Forward movement onto the existing history entry (zero `pushState()` duplicates).
  - Rapid repeated Back/Forward while a confirmation dialog is open reverts back to `fromIdx` without stacking or overwriting dialogs.
  - Missing or unexpected `__srIdx` values avoid `history.go(0)` and loops, falling back safely to `replaceState`.
  - Security/auth redirects (`bypassDirty: true` / `replace: true`) call `clearPending()` and clear `pendingPopRef` / `internalNavKindRef` so pending dialogs close cleanly on auth expiry.
  - Live `window.location` reading on mount `replaceState` keeps `/reset-password?token=...` scrubbing fully intact.

### 2.3 `FIX-S6R2-03` — Final verification evidence

- Added **`apps/web/src/stage06r2.test.tsx`** (11 deterministic tests):
  - 7 tests for `FIX-S6R2-01` (sign-in broadcast, no BroadcastChannel loop, same-user re-login without BroadcastChannel, delayed User A sign-out after User B login, HTTP `403` failure + focus suppression, HTTP `401` vs `409` mismatch handling, pre-fetch stale context rejection + context-free auth bootstrap endpoints).
  - 4 tests for `FIX-S6R2-03` (resource pagination beyond page 1 + individual delete cancel/confirm, category & tag pagination + category rename/delete, bulk category assign/clear `null` + tag add/remove + archive/restore + delete confirm/execute + atomic `409` & `429 TAG_LIMIT` feedback, genuine **second** conflict `v1 → v2 → v3` with explicit `"Keep server value"` respected).
- Extended **`apps/api/src/session-context.integration.test.ts`** (+1 PostgreSQL integration test): stale `/api/auth/sign-out` with mismatched expected headers returns `409 SESSION_CONTEXT_MISMATCH` without revoking the newer active session; matching and omitted-header sign-outs continue working.
- Extended **`tests/e2e/stage06.spec.ts`** (+1 real-browser Chromium E2E test):
  - Library → Detail → Edit → dirty Back + Cancel (draft intact) → Back + Confirm (reaches existing Detail entry) → next Back lands straight on Library (no duplicate entry) → Forward returns to Detail.
  - Second tab registers, verifies, and signs in as Bob **without signing out Alice first** → `"signed-in"` broadcast immediately clears Alice's open dirty confirmation dialog and hides Alice's content in Tab 1.
  - `/reset-password?token=scrub-check-token-123` scrubs the query string cleanly after router mount.
- Preserved exact individual 65-row mapping (`S6-01`–`S6-65`) in `08-requirements-traceability.md`; fixed unescaped pipe in `S6-24`; kept `S6-65` = `NOT VERIFIED`.

## 3. Verification Summary

| Gate                                           | Result                                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                         | PASS                                                                                                                 |
| `npm run lint`                                 | PASS (`0` errors, `0` warnings)                                                                                      |
| `npm run typecheck`                            | PASS (`5/5` workspaces)                                                                                              |
| `npm run test`                                 | PASS (**18/18 files, 168/168 tests**)                                                                                |
| `npm run test:coverage`                        | PASS (18/18 files, 168/168 tests, V8 coverage emitted)                                                               |
| `npm run build`                                | PASS (`5/5` workspaces; JS `461,265 B` / `123.80 kB` gzip; CSS `28,267 B` / `6.22 kB` gzip)                          |
| `npm audit`                                    | PASS (**0 vulnerabilities**)                                                                                         |
| `npm run dev:worker`                           | PASS (`worker.stopped`, `status: "completed"`)                                                                       |
| `npm run db:status` & `npm run db:status:test` | PASS (`0001`–`0005` applied, `pending: []`)                                                                          |
| `npm run test:integration`                     | PASS (**8/8 files, 54/54 tests**)                                                                                    |
| `npx playwright test`                          | PASS (**3/3 tests**: `auth.spec.ts` `23.8s`, `stage06.spec.ts` test 1 `28.1s`, `stage06.spec.ts` R2 test `7.5s`)     |
| Bundle secret scan                             | PASS (`WEB_BUNDLE_SECRET_HITS=0`)                                                                                    |
| Diff hygiene & migrations                      | PASS (`git diff --check` exit `0`, `git diff --cached --check` exit `0`, `packages/database/migrations/` empty diff) |
