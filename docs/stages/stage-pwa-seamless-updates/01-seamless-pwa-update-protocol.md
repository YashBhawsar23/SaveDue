# SaveDue — Seamless PWA Update Protocol & Verification

- **Branch:** `feature-testing`
- **Starting baseline:** `1a1fc00`
- **Status:** Implemented and verified locally — awaiting independent review before push, merge, or deploy

---

## 1. Objective & Behaviour Summary

SaveDue now applies service worker updates seamlessly across public pages, authentication flows, and clean authenticated sessions while protecting unsaved drafts, active submissions, and older/unresponsive browser clients.

| Surface                                               | Safe state (all clients clean & responsive)                   | Unsafe state (unsaved work, active submission, or blocked sibling)                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Public homepage (`/`)                                 | Auto-activates silently and reloads once onto the new version | Waits silently (no banner, no reload loop, no interruption)                                                                                  |
| Authentication & unsubscribe pages (`/sign-in`, etc.) | Auto-activates silently when forms are empty and idle         | Waits silently preserving entered form values and in-flight requests                                                                         |
| Authenticated workspace (`/app*`, `/settings*`)       | Auto-activates silently and reloads once onto the new version | Shows compact banner: `"A new version of SaveDue is available. Save any unfinished work before updating."` with **Update now** and **Later** |

---

## 2. Controlled Cross-Client Activation Protocol (`PROTOCOL_VERSION = 1`)

Implemented in [sw-template.js](../../../apps/web/pwa/sw-template.js), [pwa.ts](../../../apps/web/src/lib/pwa.ts), and [pwa-update-safety.ts](../../../apps/web/src/lib/pwa-update-safety.ts).

### Safeguards

- **No unconditional `skipWaiting()` and no `clients.claim()`.** `self.skipWaiting()` appears exactly once, strictly inside `handleControlledActivationRequest()`.
- **Fail-closed cross-client census (`includeUncontrolled: true`):** Per the W3C Service Worker specification, existing tabs are still controlled by the _active_ worker while the new worker is in `waiting`. The waiting worker therefore calls `self.clients.matchAll({ type: "window", includeUncontrolled: true })` to enumerate every impacted same-origin window client (both controlled and uncontrolled).
- **Per-client `MessageChannel` safety probe (`1500ms` timeout):**
  - Sender sends `{ type: "SAVEDUE_ACTIVATE_UPDATE", protocolVersion: 1, targetVersion: BUILD_VERSION, requestId }`.
  - Waiting SW validates `protocolVersion`, exact `targetVersion`, `requestId`, single-flight `activationInProgress` mutex, and sender presence.
  - Waiting SW probes every sibling window client with `SAVEDUE_UPDATE_SAFETY_PROBE`.
  - Each sibling replies `{ protocolVersion: 1, requestId, safe: true, reservationId }` only if its in-memory `dirtySources` and `busySources` sets are both empty; otherwise `{ safe: false, reason: "dirty" | "busy" }`.
  - **Conservative fallback:** Any timeout (`1500ms`), `postMessage` error, malformed reply, version mismatch, or pre-protocol older client blocks activation (`client_unresponsive` / `clients_blocked`) and leaves the waiting worker in the natural waiting lifecycle.
- **Race prevention:**
  - Safe clients hold a short-lived in-memory activation reservation (`3000ms` TTL, auto-released on abort).
  - If a user starts typing or submitting mid-probe, the client immediately clears its reservation and sends `SAVEDUE_CANCEL_UPDATE_RESERVATION` to abort activation before `skipWaiting()`.
  - Right before calling `skipWaiting()`, the waiting SW re-runs `clients.matchAll({ type: "window", includeUncontrolled: true })` and aborts (`clients_changed`) if any new window client appeared during the probe window.
- **Reload-loop & stale-asset protection:**
  - Reload occurs only if `hadControllerOnBoot === true` (never on initial install) and at most once per document lifecycle (`hasReloadedForUpdate`).
  - A single non-sensitive 16-hex public `BUILD_VERSION` is written to `sessionStorage` (`savedue-sw-reloaded-version`, wrapped in `try/catch`) to prevent repeated reloads for the same build within a tab session.
  - No private notes, URLs, passwords, or form drafts are ever persisted to browser storage.
  - Existing Stage 19.1-R hardening remains intact: deterministic cache versioning, failed-install cleanup safety, 100-entry / 2 MiB / 10 MiB budgets, API/auth bypass, offline fallback CSP headers, and preservation of unrelated origin caches.

### User Actions on Authenticated Workspaces

- **Update now:**
  - Active submission in progress: refuses safely and displays `"Please wait for the current action to finish before updating."`.
  - Unsaved draft in this tab: opens confirmation dialog (`"Discard unsaved work and update?"`). Cancelling keeps all drafts intact. Confirming allows discarding local unsaved state while _still_ probing every sibling tab strictly (if another tab has unsaved work or is unresponsive, activation is aborted with zero data loss).
  - Clean tab: requests activation immediately; if blocked by another tab, displays a calm inline explanation without losing work.
- **Later:** Dismisses the banner in memory for the current waiting `BUILD_VERSION` without activating or clearing drafts. Dismissal resets automatically when a newer `BUILD_VERSION` installs.

---

## 3. Tracked Unsaved Work & Active Submissions

All tracking lives strictly in memory (`pwa-update-safety.ts`) using boolean source IDs:

- `DirtyGuardProvider` (`SaveResourcePage`, `EditResourcePage`).
- `QuickSavePanel` (floating Quick Save draft + submission).
- `DashboardPage` (`QuickSaveCard` URL input + submission).
- `PublicPages` (`RegisterPage`, `SignInPage`, `VerifyEmailPendingPage`, `ForgotPasswordPage`, `ResetPasswordPage` entered fields + submissions).
- `UnsubscribePage` (confirmation submission).
- `DictionaryPages` (category/tag drafts + create/rename/delete mutations).
- `AccountPages` (`ProfileSettingsPage`, `ChangePasswordPage`, `SessionsPage`, `DeleteAccountPage`).
- `ResourceReminderCard` & `RemindersPage` (reminder modals + mutations).
- `AiPreferencesCard` & `NotificationPreferencesCard` (preference updates).

---

## 4. Verification Results

- **Prettier (`--check --end-of-line auto`):** PASS
- **ESLint (`npm run lint`):** PASS
- **Typecheck (`npm run typecheck`):** PASS (all 5 workspaces)
- **Production build (`npm run build`):** PASS (`vite built in 2.94s`, `index-DHRDr1bB.js` `341.92 kB`)
- **Dependency audit (`npm audit --audit-level=low`):** PASS (`found 0 vulnerabilities`)
- **Unit & component tests (`npx vitest run --maxWorkers=2`):** PASS — `68/68` files, `513/513` tests (covering SW sandbox census, dirty/busy/timeout/cancel/new-tab-race aborts, `includeUncontrolled: true`, homepage/auth suppression, `Update now`/`Later`, discard confirmation, and reload-loop guard)
- **PostgreSQL integration tests (`npm run test:integration`):** PASS — `24/24` files, `130/130` tests (zero deadlocks)
- **Playwright E2E (`tests/e2e/stage19-1-pwa.spec.ts` + full suite):**
  - Full suite: `16/17` passed before fixing the new poll assertion in `stage19-1-pwa.spec.ts`.
  - Fixed `tests/e2e/stage19-1-pwa.spec.ts`: **2/2 passed** (`30.2s`), verifying in real Chromium that:
    - Tab A (authenticated, unsaved Quick Save URL + private note) shows the compact banner with **Update now** and **Later**, never reloads, and survives **Cancel** and **Later**.
    - Sibling Tab B on `/` shows zero update banner and never force-reloads Tab A.
    - Discarding the draft in Tab A seamlessly auto-activates Build B, reloads both Tab A and Tab B onto Build B, deletes Build A's cache, and preserves `unrelated-origin-cache`.
    - Failed Build C update (missing precache asset) leaves Build B active and removes Build C's partial cache.
- **`git diff --check`:** PASS
- **Screenshot updated:** [07-update-banner-desktop.png](../stage-19-1-pwa/screenshots/07-update-banner-desktop.png)

---

## 5. Known Limitations of Cross-Tab Coordination

1. **Background-throttled or frozen tabs:** Browsers can throttle JS execution in hidden tabs or OS-suspended windows. If a sibling tab cannot answer the `MessageChannel` probe within `1500ms`, the update safely defers rather than risking data loss.
2. **Older pre-protocol clients:** Tabs running an older SaveDue build without the `SAVEDUE_UPDATE_SAFETY_PROBE` listener will time out and conservatively block early activation until naturally closed or refreshed.
3. **Browser-managed `sessionStorage` availability:** In strict private browsing modes where `sessionStorage` is unavailable or cleared, the module-level `hasReloadedForUpdate` guard still prevents multiple reloads per document lifecycle, while cross-reload loop detection relies on the browser completing navigation cleanly onto the new build.
4. **Physical-device PWA testing:** Standalone install/update behaviour was verified in Chromium desktop/mobile E2E only; real iOS Safari and Android Chrome installed PWA checks remain unverified locally.
5. **Uncommitted/untracked forms:** Any future form added to the app must call `useTrackUnsavedWork` / `useTrackActiveOperation` (or integrate with `DirtyGuardProvider`) to participate in update safety checks.
