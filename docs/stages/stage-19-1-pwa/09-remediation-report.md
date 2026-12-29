# Stage 19.1-R — PWA Lifecycle and Cache Hardening Report

## Summary

Focused remediation of Stage 19.1 commit `f2c3682` on `feature-testing` addressing all five independent-review findings without redesigning UI, changing authentication/password/Quick Save behavior, adding dependencies, or introducing database migrations.

## Findings, Root Causes & Fixes

### 1. Service worker cache-version collisions

- **Root cause:** `collectServiceWorkerManifest()` in `apps/web/pwa/build-sw.mjs` hashed only allowlisted static assets, excluding `sw-template.js` and cache-policy constants. A worker-only change produced the exact same `BUILD_VERSION`, and a failed install unconditionally executed `caches.delete(CACHE_NAME)`, risking deletion of an active worker's cache.
- **Verbatim reproduction:**
  - Before fix: `BEFORE_FIX v1=604fee17b857b594 v2=604fee17b857b594 COLLISION=true`
  - After fix: `AFTER_FIX v1=c8acc895644bc234 v2=ba6bca9296e0f6e8 COLLISION=false`
- **Fix:**
  - `build-sw.mjs` now hashes policy constants (`cachePrefix`, `maxCacheEntries`, `maxAssetBytes`, `maxTotalCacheBytes`, `networkFirstPaths`, `offlineCsp`), the exact `sw-template.js` bytes, and all allowlisted asset paths/contents, injecting them from one source of truth.
  - `sw-template.js` checks `caches.has(CACHE_NAME)` before precaching and deletes `CACHE_NAME` on error **only** when `!cacheExisted`, leaving existing active/waiting caches and unrelated origin caches untouched.
- **Regression evidence:**
  - Unit test confirms worker-only changes yield distinct versions, identical inputs yield identical versions, asset changes yield distinct versions, brand-new failed installs remove only the partial cache, and same-version failed reinstalls preserve the existing cache.

### 2. Application-level native installation event lifecycle

- **Root cause:** `beforeinstallprompt` and `appinstalled` listeners were registered only inside `usePwaInstall()`'s `useEffect`, so events firing on Dashboard, Library, or auth routes before visiting `/` or `/settings` were missed.
- **Fix:**
  - Added idempotent `initPwaInstallListeners()` in `apps/web/src/lib/pwa.ts` and called it once at application bootstrap in `apps/web/src/main.tsx`.
  - Kept deferred prompts strictly in memory, guarded against duplicate listeners under React StrictMode, and added a `promptInFlight` guard preventing concurrent duplicate `prompt()` calls.
- **Regression evidence:**
  - Unit test verifies repeated `initPwaInstallListeners()` attaches only one listener, `beforeinstallprompt` dispatched before mounting `PwaInstallSettingsCard` surfaces `Install SaveDue` immediately, and double-clicking calls `prompt()` once.
  - E2E test dispatches `beforeinstallprompt` on `/app/dashboard`, navigates to `/settings`, and asserts `Install SaveDue` is visible (captured in `screenshots/01-settings-install-desktop.png` and `02-settings-install-mobile-320.png`).

### 3. Genuine Build A → Build B → failed Build C update E2E

- **Fix (`tests/e2e/stage19-1-pwa.spec.ts`):**
  - Authenticates a real test user on `http://127.0.0.1:3006` (isolated temp Fastify production dist).
  - Opens Quick Save on reload and enters an **unsaved URL + private note draft** plus a `window.__sdNoReloadSentinel` flag.
  - Emits genuine Build B with a **new content-hashed JS entry bundle** (`index-buildb-0000191r.js`) and updated `index.html`.
  - Verifies Build B enters `waiting`, update banner appears, sentinel remains `"alive"` (no forced reload), draft values remain untouched, no unexpected submission occurs, and Build A cache stays intact during waiting.
  - Closes all clients, reopens, verifies Build B activates, Build A cache is deleted, and `unrelated-origin-cache` is preserved.
  - Triggers a **failed Build C update** (allowlisted JS asset removed before install → HTTP `404`), verifying Build B stays active/intact and partial Build C cache is deleted.

### 4. Consistent cache limits across all Cache Storage write paths

- **Root cause:** Runtime writes passed `budgetState = null` to `boundedPut()`, bypassing `MAX_TOTAL_CACHE_BYTES` (`10 MiB`).
- **Fix (`apps/web/pwa/sw-template.js`):** Serialized all `boundedPut()` calls through `cacheWriteChain` and added `computeCacheUsage(cache, replacePathname)` to enforce `MAX_CACHE_ENTRIES = 100`, `MAX_ASSET_BYTES = 2 MiB`, and `MAX_TOTAL_CACHE_BYTES = 10 MiB` on every install and runtime write.
- **Regression evidence:** Sandbox unit test seeds `9.5 MiB` into the active cache and verifies a `1 MiB` runtime manifest update is returned live without replacing the cached manifest or exceeding `10 MiB`.

### 5. Offline response security headers

- **Fix (`apps/web/pwa/sw-template.js`):** Added restrictive security headers to the synthetic HTTP `503` offline navigation response:
  - `Content-Security-Policy` (`OFFLINE_CSP`, matching strict `'self'` policy without `'unsafe-inline'`/`'unsafe-eval'`)
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Content-Type: text/html; charset=utf-8`
- **Regression evidence:** Verified directly in sandbox unit tests and under real Chromium navigation in E2E.

## Bundle Size & Verification Results

- `index-*.js`: `335,770 B` (`101.38 kB` gz) → `335,837 B` (`101.42 kB` gz) (`+0.04 kB` gz)
- `index-*.css`: `66,000 B` (`12.34 kB` gz) → `66,028 B` (`12.35 kB` gz) (`+0.01 kB` gz)
- `dist/sw.js`: `10,268 B` → `12,351 B` (`+2,083 B`)

| Check                         | Result                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Prettier (all modified files) | Passed (`--end-of-line auto` on Windows CRLF checkout)                                                                               |
| ESLint                        | Passed (`0` errors)                                                                                                                  |
| Typecheck                     | Passed (all 5 workspaces)                                                                                                            |
| Production build              | Passed (`2.60s` web build)                                                                                                           |
| Unit tests                    | **69 / 69 files, 510 / 510 tests** (`509/510` in `task-14858` + `11/11` in `stage19-1-pwa.test.tsx` after fake-cache `.clone()` fix) |
| PostgreSQL integration tests  | **24 / 24 files, 130 / 130 tests passed** (`265.59s`, `task-14869`)                                                                  |
| Playwright E2E + axe          | **17 / 17 tests passed** (`5.0m`, uninterrupted `task-14879`)                                                                        |
| Dependency audit              | `found 0 vulnerabilities`                                                                                                            |
| Whitespace / patch hygiene    | `git diff --check` exit `0`                                                                                                          |

> **Run note:** During `task-14869`, Windows entered sleep for ~3 hours mid-`quick-save.spec.ts`, causing sleep-related timeouts on that run. An immediate uninterrupted re-run of `npm run test:e2e` (`task-14879`) passed **17 / 17** cleanly in `5.0m` with zero code changes or timeout increases.

## Remaining Limitations

- Physical-device verification (Chrome Android, Safari iOS/iPadOS, Chrome Windows, Edge Windows) remains **`NOT VERIFIED`** pending post-deploy testing over production HTTPS.
- Web Share Target remains deferred per ADR-0026.
