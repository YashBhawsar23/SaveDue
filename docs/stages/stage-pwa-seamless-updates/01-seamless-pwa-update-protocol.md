# SaveDue — Seamless PWA Update Protocol & Verification

- **Branch:** `feature-testing`
- **Starting baseline:** `5d4cfab` (Safety Remediation on top of `1a1fc00`)
- **Status:** Remediated and verified locally — awaiting independent review before push, merge, or deploy

---

## 1. Objective & Behaviour Summary

SaveDue applies service worker updates seamlessly across public pages, authentication flows, and clean authenticated sessions while protecting unsaved drafts, active submissions, and older-build browser clients.

| Surface                                               | Safe state (all clients clean & responsive)                   | Unsafe state (unsaved work, active submission, or blocked sibling)                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Public homepage (`/`)                                 | Auto-activates silently and reloads once onto the new version | Waits silently (no banner, no reload loop, no interruption)                                                                                  |
| Authentication & unsubscribe pages (`/sign-in`, etc.) | Auto-activates silently when forms are empty and idle         | Waits silently preserving entered form values and in-flight requests                                                                         |
| Authenticated workspace (`/app*`, `/settings*`)       | Auto-activates silently and reloads once onto the new version | Shows compact banner: `"A new version of SaveDue is available. Save any unfinished work before updating."` with **Update now** and **Later** |

---

## 2. Two-Phase Controlled Cross-Client Activation Protocol (`PROTOCOL_VERSION = 2`)

Implemented in [sw-template.js](../../../apps/web/pwa/sw-template.js), [pwa.ts](../../../apps/web/src/lib/pwa.ts), and [pwa-update-safety.ts](../../../apps/web/src/lib/pwa-update-safety.ts).

### Safeguards

- **No unconditional `skipWaiting()` and no `clients.claim()`.** `self.skipWaiting()` appears exactly once, strictly inside `handleControlledActivationRequest()`.
- **Fail-closed cross-client census (`includeUncontrolled: true`):** Per the W3C Service Worker specification, existing tabs are controlled by the _active_ worker while the new worker is in `waiting`. The waiting worker enumerates every impacted window client using `self.clients.matchAll({ type: "window", includeUncontrolled: true })`.
- **Two-phase `MessageChannel` coordination:**
  - **Phase 1 — `SAVEDUE_UPDATE_SAFETY_PROBE` (`1500ms` timeout):** Sender dispatches `{ type: "SAVEDUE_ACTIVATE_UPDATE", protocolVersion: 2, targetVersion: BUILD_VERSION, requestId }`. Waiting SW validates protocol version, exact `targetVersion`, `requestId`, single-flight `activationInProgress` mutex, and sender presence. Every sibling replies `{ protocolVersion: 2, targetVersion, requestId, safe: true }` only when clean and idle, recording a local reservation keyed strictly by `(targetVersion, requestId)`.
  - **Re-enumeration #1:** SW re-runs `clients.matchAll({ type: "window", includeUncontrolled: true })` and aborts (`clients_changed`) if any new tab appeared during Phase 1.
  - **Phase 2 — `SAVEDUE_UPDATE_COMMIT_CHECK` (`1000ms` timeout):** Immediately before `self.skipWaiting()`, the waiting SW probes **every** participating client (including sender) to confirm its `(targetVersion, requestId)` reservation is still valid, unexpired, and safe. Any missing reservation, timeout, dirty/busy transition, or late cancellation aborts `skipWaiting()` and releases all matching reservations across all participating clients.
  - **Re-enumeration #2 & final cancellation check:** Right before `self.skipWaiting()`, the waiting SW confirms no new window client appeared and no cancellation arrived for `(targetVersion, requestId)`.
- **Scoped reservation & cancellation correlation:**
  - Active reservations live in a bounded map (`MAX_ACTIVE_RESERVATIONS = 16`, `4000ms` reservation TTL, `1500ms` commit-hold TTL) keyed by `${targetVersion}\0${requestId}` — eliminating the previous sibling `reservationId` vs `requestId` mismatch and concurrent overwrite races.
  - Each reservation retains the originating `event.source` `ServiceWorker` reference so a sibling can emit `SAVEDUE_CANCEL_UPDATE_RESERVATION` with the exact `(protocolVersion, targetVersion, requestId)` even if it has not yet discovered `registration.waiting` (with fallback to version-matched `waitingWorkerRef` and `getRegistration("/")`).
  - Release messages (`SAVEDUE_RELEASE_UPDATE_RESERVATION`) remove strictly the matching `(requestId, targetVersion)` entry without affecting unrelated concurrent reservations.
  - Conflicting discard-mode replacement of an active reservation is refused.
- **Scoped manual discard confirmation (`DiscardConfirmationSnapshot`):**
  - Opening **"Discard unsaved work and update?"** captures `{ dirtySources, draftRevision, targetVersion }`.
  - Confirming authorises discarding **only** that exact local draft snapshot. If any active operation starts, any draft source changes, or a different worker version replaces the waiting worker, confirmation is rejected and user work is preserved.
  - Sibling tabs are still probed strictly and can never be overridden by another tab's confirmation.
- **Deferred reload, redundant waiting worker & stale notification handling:**
  - If a tab becomes dirty/busy between Phase 2 commit and `controllerchange`, it sets `deferredReloadPending = true`, retains the update banner, and executes at most one safe reload once local work completes (or the user confirms discarding that exact snapshot).
  - Watching `statechange` on `waitingWorkerRef` (plus focus/visibility checks) clears stale banner state immediately when a waiting worker becomes `redundant` or matches `runningBuildVersion`, while preserving the banner when `deferredReloadPending === true`.
  - Reload occurs only if `hadControllerOnBoot === true` and at most once per document lifecycle (`hasReloadedForUpdate`), guarded by the non-sensitive 16-hex public `BUILD_VERSION` in `sessionStorage` (`savedue-sw-reloaded-version`, wrapped in `try/catch`).

### Bounded Older-Build Cache Retention & Waiting-Cache Protection

- On boot, each controlled client reads its initial controller's `GET_VERSION` once into in-memory `runningBuildVersion` (never overwritten as controllers change) and sends `SAVEDUE_PRUNE_OBSOLETE_CACHES`.
- **`pruneObsoleteCaches()`** (run on `activate` and `SAVEDUE_PRUNE_OBSOLETE_CACHES`):
  - **Immediately returns without deleting anything** whenever `self.registration?.waiting` or `self.registration?.installing` exists — preventing an active older worker from deleting a waiting newer worker's precache when another tab loads (defect caught and fixed during real-browser stale-asset E2E verification).
  - Queries live window clients via `SAVEDUE_GET_CLIENT_BUILD` (`500ms` timeout) and retains `savedue-static-<version>` caches still referenced by open clients (up to `MAX_RETAINED_PREVIOUS_CACHES = 2`; also retains up to 2 caches conservatively when a live client cannot confirm its build version).
  - Deletes only unreferenced obsolete `savedue-static-*` caches; never deletes `unrelated-origin-cache`.
- **Read-only stale hashed asset fallback:**
  - For exact same-origin `GET` requests matching `/^\/assets\/[A-Za-z0-9._-]+\.(?:js|mjs|css|woff|woff2)$/` with no query string, no `Authorization` header, and not in the active build's `ALLOWED_PATHS`, the active SW checks retained `savedue-static-*` caches read-only (zero cache writes) so deferred older-build tabs keep loading chunks even when obsolete hashed files return HTTP 404 from the server.
  - Preserves all Stage 19.1-R static allowlist, 100-entry / 2 MiB / 10 MiB budgets, API/auth bypass, offline CSP headers, and failed-install recovery invariants.

---

## 3. Active-Operation & Unsaved-Work Protection

All tracking lives strictly in memory (`pwa-update-safety.ts`) with ref-counted synchronous locks (`beginActiveOperation(sourceId)` returning an idempotent release function):

- **Central HTTP mutation protection ([api.ts](../../../apps/web/src/api.ts)):** Every non-`GET`/`HEAD`/`OPTIONS` request dispatched through `requestJson()` synchronously acquires `beginActiveOperation("api-mutation")` before `fetch()` and releases it strictly in `finally`, protecting every state-changing API request across the entire application from the exact instant it starts until its response settles.
- **Dirty-to-submitting protection (eliminated false-safe windows):**
  - [SaveResourcePage.tsx](../../../apps/web/src/pages/SaveResourcePage.tsx): Keeps `setDirty(isDirty)` active during submission (no longer clears via `isDirty && !submitting`), tracks `useTrackActiveOperation("save-resource-submit", submitting)`, and wraps `handleSubmit` synchronously with `beginActiveOperation("save-resource-submit")` through post-save cache invalidations.
  - [EditResourcePage.tsx](../../../apps/web/src/pages/EditResourcePage.tsx): Keeps `setDirty(isDirty)` active during submission, tracks `submitting || loadingLatest`, and wraps both `submitPatch` and `handleLoadLatestForReview` synchronously with `beginActiveOperation(...)`.
  - [QuickSavePanel.tsx](../../../apps/web/src/components/quick-save/QuickSavePanel.tsx): Synchronous `beginActiveOperation("floating-quick-save-submit")` around `resourcesApi.create`.
  - [PublicPages.tsx](../../../apps/web/src/pages/PublicPages.tsx) & [auth-context.tsx](../../../apps/web/src/auth-context.tsx): Synchronous `beginActiveOperation(...)` bridges `SignInPage` (`signIn` → `refresh({ mode: "establish" })`), `auth-establish`, and `auth-signout`.
- **Additional audited workspace & dialog tracking:**
  - [LibraryPage.tsx](../../../apps/web/src/pages/LibraryPage.tsx): `toggleMutation`, `deleteMutation`, `bulkMutation`, plus open bulk/delete dialogs.
  - [ResourceDetailPage.tsx](../../../apps/web/src/pages/ResourceDetailPage.tsx): `extractMutation`, `updateMutation`, `deleteMutation`, plus delete/query-consent dialogs.
  - [NotificationsPage.tsx](../../../apps/web/src/pages/NotificationsPage.tsx): `markReadMutation`, `markAllMutation`.
  - [DashboardPage.tsx](../../../apps/web/src/pages/DashboardPage.tsx): `QuickSaveCard`, `resourcePatchMutation`, `completeReminderMutation`, `markNotifReadMutation`, plus archive dialog.
  - [EnrichmentPanel.tsx](../../../apps/web/src/components/resources/EnrichmentPanel.tsx): `requestMutation`, `reviewMutation`, `scheduleFromDeadlineMutation`, plus confirmation/deadline dialogs.
  - Previously wired sources retained: `DirtyGuardProvider`, `DashboardPage` `QuickSaveCard`, `PublicPages` (all 5 auth forms), `UnsubscribePage`, `DictionaryPages`, `AccountPages`, `ResourceReminderCard`, `RemindersPage`, `AiPreferencesCard`, `NotificationPreferencesCard`.

---

## 4. Verification Results

- **Prettier (`--check --end-of-line auto`):** PASS
- **ESLint (`npm run lint`):** PASS (`0` errors, `0` warnings)
- **Typecheck (`npm run typecheck`):** PASS (all 5 workspaces)
- **Production build (`npm run build`):** PASS (`vite built in 696ms`, `index-ZlFqzBBo.js` `347.84 kB`)
- **Dependency audit (`npm audit --audit-level=low`):** PASS (`found 0 vulnerabilities`)
- **Unit & component suite (`npx vitest run --maxWorkers=2`):** PASS — **`68/68` files, `517/517` tests** (`102.76s`), including:
  - Two-phase SW protocol (`SAVEDUE_UPDATE_SAFETY_PROBE` + `SAVEDUE_UPDATE_COMMIT_CHECK`), `includeUncontrolled: true`, Phase 2 abort on dirty transition, late new-client abort, wrong-version cancellation ignored, timeout abort, and concurrent activation rejection.
  - Real sibling-generated cancellation test using the actual sibling coordinator handler **without prior waiting-worker discovery**, verifying exact `(protocolVersion, targetVersion, requestId)` cancellation cancels activation.
  - Dirty-to-submitting transition never reports false-safe.
  - Scoped reservation release, conflicting discard replacement rejection, and `DiscardConfirmationSnapshot` rejection on active operation or newly added draft.
  - Redundant waiting worker clears stale banner state immediately.
  - Bounded older-build cache retention while a live client executes Build A, read-only stale hashed asset serving when server returns 404, query/auth bypass, post-reload pruning, and waiting-worker cache protection during `SAVEDUE_PRUNE_OBSOLETE_CACHES`.
- **PostgreSQL integration suite (`npm run test:integration`):** PASS — **`24/24` files, `130/130` tests** (zero deadlocks).
- **Playwright E2E suite:**
  - Full uninterrupted run across all 17 tests: `16/17` passed before the new stale-asset assertion revealed the waiting-cache prune race (fixed in `sw-template.js`).
  - Final `tests/e2e/stage19-1-pwa.spec.ts` after fix: **`2/2` passed** (`32.8s`), verifying Build A → Build B waiting lifecycle (full 44-entry precache preserved when Tab B opens while Build B is waiting), public homepage suppression, `Update now`/`Later`/discard protection, failed Build C safety, real deleted Build B lazy chunk returning HTTP 404 from server while read-only retained-cache fallback serves HTTP 200 without writing to Build D's cache, and clean post-reload pruning.
- **`git diff --check`:** PASS (LF/CRLF warnings only, zero whitespace errors).

---

## 5. Known Limitations of Cross-Tab Coordination

1. **Background-throttled or frozen tabs:** Browsers can throttle JS execution in hidden tabs or OS-suspended windows. If a sibling tab cannot answer Phase 1 (`1500ms`) or Phase 2 (`1000ms`), activation safely defers rather than risking data loss.
2. **Older pre-protocol clients:** Tabs running an older build without `PROTOCOL_VERSION = 2` listeners time out and conservatively block early activation until naturally closed or refreshed.
3. **Browser-managed `sessionStorage` availability:** Where `sessionStorage` is unavailable or cleared, module-level `hasReloadedForUpdate` still prevents multiple reloads per document lifecycle.
4. **Physical-device PWA testing:** Verified in Chromium desktop/mobile E2E only; physical iOS Safari and Android Chrome installed PWA checks remain unverified locally.
5. **Unbounded tab churn / cache cap:** Retained older-build caches are intentionally capped at `MAX_RETAINED_PREVIOUS_CACHES = 2` to protect browser storage quotas; tabs still open on builds older than the two most recently retained versions fall back to normal network fetching.
