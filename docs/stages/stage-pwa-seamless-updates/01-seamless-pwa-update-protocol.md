# SaveDue — Simplified PWA Update Lifecycle & Verification

- **Branch:** `feature-testing`
- **Baseline:** Stage 19.1-R (`1a1fc00`) — complex cross-tab activation protocol from `5d4cfab` / `8c89f7a` removed
- **Status:** Implemented and verified locally — awaiting independent review before push, merge, or deploy

---

## 1. Design Decision & Behaviour Summary

Following independent review of the cross-tab activation protocol, SaveDue intentionally uses the **natural browser service worker waiting lifecycle** for safe, maintainable production updates rather than forced activation or cross-tab coordination.

| Surface                                                         | Waiting update behaviour                                                                                                                                              |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public homepage (`/`)                                           | **No notification.** Updates activate naturally once all open SaveDue tabs are closed and reopened.                                                                   |
| Authentication & unsubscribe pages (`/sign-in`, `/register`, …) | **No notification.** Entered form values and active requests are never interrupted.                                                                                   |
| Authenticated workspace (`/app*`, `/settings*`)                 | Displays a compact, dismissible banner: `"A new version of SaveDue is available. Save your work, then close all SaveDue tabs and reopen to update."` with **Dismiss** |

---

## 2. Implementation Details

### Service worker ([sw-template.js](../../../apps/web/pwa/sw-template.js))

- Restored verbatim to the verified Stage 19.1-R static-only service worker:
  - **Zero `skipWaiting()`**, **zero `clients.claim()`**, **zero forced reloads**, and **zero cross-tab activation messaging**.
  - Deterministic SHA-256 `BUILD_VERSION` covering allowlisted asset contents, the service worker template, and cache policy inputs.
  - Strict exact-path static allowlist (excludes `/`, `/index.html`, `/api/*`, `/internal/*`, `/health`, `/ready`, `/docs/*`, `/openapi.json`, query-bearing URLs, `Authorization` headers, redirects, opaque/non-200 responses, and `private`/`no-store` responses).
  - Enforces 100-entry / 2 MiB per-asset / 10 MiB aggregate cache budgets.
  - Safe failed-install cleanup (never deletes an existing active or waiting cache; removes only partial newly created caches).
  - Strict offline fallback CSP headers (`offline.html` returned with HTTP 503 and `no-store` only on genuine navigation network failure).
  - On natural activation (after all older clients close), deletes only obsolete `savedue-static-*` caches and preserves unrelated origin caches.

### Update notification & dismissal ([pwa.ts](../../../apps/web/src/lib/pwa.ts), [PwaUpdateBanner.tsx](../../../apps/web/src/components/pwa/PwaUpdateBanner.tsx))

- `usePwaUpdate()` observes `registration.waiting`, `registration.installing` `statechange`, `updatefound`, waiting worker `statechange` (`redundant` / `activated`), and focus/visibility checks.
- **No flash on refresh:** Resolves the waiting worker's `GET_VERSION` before surfacing the banner so a previously dismissed waiting version never flashes during ordinary page reloads.
- **Persistent, privacy-safe dismissal:** Stores only the validated 16-hex public `BUILD_VERSION` (`/^[0-9a-f]{16}$/`) under `localStorage["savedue-sw-dismissed-version"]` (wrapped in `try/catch`). No drafts, URLs, notes, emails, or tokens are ever stored.
  - Dismissing hides the notice across ordinary refreshes for the same waiting version.
  - When a genuinely newer waiting version installs, the notice reappears cleanly.
  - Once the active controller catches up to the dismissed version, the stored key is removed automatically.
- **Honest copy & route suppression:** Rendered strictly when `status === "authenticated"` and `isAuthenticatedWorkspaceRoute(location.pathname)` is `true`. Never displays a button that claims an update can be applied immediately while other tabs remain open.

### Removed complexity

- Deleted `apps/web/src/lib/pwa-update-safety.ts`.
- Reverted all `useTrackUnsavedWork`, `useTrackActiveOperation`, `beginActiveOperation`, and `initPwaUpdateCoordinator` hooks from `main.tsx`, `api.ts`, `auth-context.tsx`, `dirty-guard.tsx`, and all workspace/auth pages and components back to `1a1fc00`.

---

## 3. Verification Results (Uninterrupted Final Run)

- **Prettier (`--check --end-of-line auto`):** PASS
- **ESLint (`npm run lint`):** PASS (`0` errors, `0` warnings)
- **Typecheck (`npm run typecheck`):** PASS (all 5 workspaces)
- **Production build (`npm run build`):** PASS (`vite built in 2.59s`, `index-By0NTnRi.js` `336.43 kB`)
- **Dependency audit (`npm audit --audit-level=low`):** PASS (`found 0 vulnerabilities`)
- **Unit & component suite (`npx vitest run --maxWorkers=2`):** PASS — **`68/68` files, `511/511` tests**
  - Includes clean Stage 19.1-R SW verification (`apps/api/src/stage19-1-pwa.test.ts` confirms zero `skipWaiting(` and zero `clients.claim`) and `apps/web/src/stage19-1-pwa.test.tsx` (workspace-only banner, public/auth route suppression, persistent dismissal across refresh for the same waiting version, reappearance on newer version, redundant worker clearing, and automatic cleanup of the dismissed key once active).
- **PostgreSQL integration suite (`npm run test:integration`):** PASS — **`24/24` files, `130/130` tests** (zero deadlocks)
- **Playwright E2E suite (`npx playwright test`):** PASS — **`17/17` tests** (`5.7m`), including `tests/e2e/stage19-1-pwa.spec.ts` (`2/2`):
  - Build A → Build B enters `waiting` naturally with zero forced reload and intact Quick Save URL + private note draft.
  - Authenticated workspace shows the compact dismissible banner with honest copy and no `Update now` button; public homepage `/` displays zero update notice.
  - Dismissing stores only the 16-hex `BUILD_VERSION` and stays hidden across ordinary reload.
  - Closing all controlled tabs allows Build B to activate naturally, clean up Build A's cache, preserve `unrelated-origin-cache`, and clear the stale dismissed key.
  - Failed Build C update (missing precache asset) leaves Build B active and removes Build C's partial cache.
- **`git diff --check`:** PASS
- **Updated screenshot:** [07-update-banner-desktop.png](../stage-19-1-pwa/screenshots/07-update-banner-desktop.png)

---

## 4. Deliberate Limitation

Older open SaveDue tabs and installed PWA windows continue running the active service worker version until **all** open SaveDue tabs/windows for the origin are closed and reopened. During that period, newly deployed service worker updates remain safely in the browser's `waiting` state rather than forcing activation or interrupting active sessions, unsaved drafts, or authentication flows.
