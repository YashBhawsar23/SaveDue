# Stage 21-R — Final Release Readiness & Verification Report

- **Date:** 2026-12-30
- **Branch:** `feature-testing`
- **Previous Stage 21 commit:** `be57c4c`
- **Extension version:** `1.0.0` (Manifest V3)
- **Status:** **HARDENING COMPLETE — READY FOR INDEPENDENT REVIEW** (no push, merge, GitHub Release publication, or deploy performed)

---

## 1. Stage 21-R Findings Resolved

| Finding                                                                                                      | Remediation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Status                                      |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| **1. Clean-checkout `npm ci` failure (`@saved-resources/extension@1.0.0` missing from `package-lock.json`)** | Updated `package-lock.json` via `npm install --package-lock-only` (`+11` lines only: `apps/extension` & `node_modules/@saved-resources/extension` link; zero unrelated dependency upgrades). Verified real `npm ci` in an isolated clean detached Git worktree.                                                                                                                                                                                                                                                                                                                                  | **PASS**                                    |
| **2. Sensitive SaveDue URL validation bypasses**                                                             | Expanded `packages/shared/src/capture-handoff.ts` to cover `http:` & `https:`, `savedue.online`, `www.savedue.online`, trailing-dot hostnames, repository-confirmed legacy Render host `savedue-private-beta.onrender.com`, case-insensitive/repeated/trailing slashes (collapsing `//` before `new URL()`), dot segments, percent-encoded and double-encoded paths, and all auth/token/account/settings/admin/capture/API/ops routes. Applied `validateCapturableUrl()` at popup, context menu, fragment parser, manual edit, and final submission. External lookalike paths remain capturable. | **PASS**                                    |
| **3. Account-bound draft isolation & router fragment sync**                                                  | Refactored `CapturePage` so the initial pre-auth URL survives only first sign-in and is moved into `AuthenticatedCaptureForm` keyed by `${user.id}:${session.id}`. Sign-out or any account/session change unmounts the form and wipes **all** fields including edited URL. Added pre-dispatch `expectedAuthContext` check, fenced async updates across cache invalidation, kept `submittingRef` locked through invalidation, and scrubbed `#url=` via `navigate(CAPTURE_ROUTE_PATH, { replace: true, bypassDirty: true })` so `RouterProvider` state stays in sync.                              | **PASS**                                    |
| **4. Production extension destination enforcement**                                                          | Updated `apps/extension/vite.config.ts` to reject any non-canonical `VITE_SAVEDUE_ORIGIN` unless explicit `SAVEDUE_ALLOW_DEV_ORIGIN=1` + loopback origin is set. Updated `scripts/package-extension.mjs` to remove the dev-origin bypass and strictly verify both compiled `dist/` files and the reopened final ZIP contain `https://savedue.online` and zero loopback/`www.`/`http:`/alternative origins. Verified with negative Vite and packager tests.                                                                                                                                       | **PASS**                                    |
| **5. Actual browser-extension workflow testing**                                                             | Added an HTTP fixture webpage to `stage21-extension.spec.ts` verifying real MV3 `chrome.windows.create` popup capture & `chrome.tabs.create` hyperlink-distinct handoff in full Chromium, plus real unpacked extension smoke checks in Edge and Brave (`0` console/CSP errors). Clearly marked native OS toolbar/context-menu clicks and desktop Google Chrome as `NOT VERIFIED` on this headless host.                                                                                                                                                                                          | **PASS (with disclosed manual GUI checks)** |

---

## 2. Verification Results

| Check                                                                                        | Result   | Details                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Negative Vite build checks (4 non-canonical origins)                                         | **PASS** | Rejected `http://127.0.0.1:5173`, `https://www.savedue.online`, `http://savedue.online`, `https://evil.example`                                                                                |
| Prettier / ESLint / Typecheck (6 workspaces)                                                 | **PASS** | `0` errors, `0` warnings                                                                                                                                                                       |
| Production build (`npm run build`)                                                           | **PASS** | `web` (`index-Ce_SEScK.js` `337.98 kB` / `102.27 kB` gzip; `CapturePage` `19.68 kB` / `6.83 kB` gzip) + `extension` (`31,046` B uncompressed)                                                  |
| Deterministic extension package (`npm run package:extension`)                                | **PASS** | `10` entries, `31,046` B uncompressed (`30.3 KB`), `19,182` B ZIP (`18.7 KB`), target **`https://savedue.online`**, SHA-256 `be2a5c30104044ef9a930d68ca7200d3b1e8d7ff79a6f89c1a7af5df92e337bf` |
| Full unit & component suite (`npx vitest run --maxWorkers=2`)                                | **PASS** | **`72/72` files, `541/541` tests** (`114.51s`)                                                                                                                                                 |
| PostgreSQL integration suite (`npm run test:integration`)                                    | **PASS** | **`24/24` files, `130/130` tests** (`286.00s`)                                                                                                                                                 |
| Full Playwright E2E suite (`npx playwright test`)                                            | **PASS** | **`19/19` tests passed** in one uninterrupted run (`5.7m`)                                                                                                                                     |
| Dependency audit (`npm audit --audit-level=low`)                                             | **PASS** | `found 0 vulnerabilities`                                                                                                                                                                      |
| `git diff --check`                                                                           | **PASS** | Zero formatting/whitespace errors                                                                                                                                                              |
| Real unpacked Edge & Brave smoke check                                                       | **PASS** | Service worker registered, popup rendered, `0` console/CSP errors                                                                                                                              |
| Clean-checkout isolated detached worktree (`npm ci` + `npm run check` + `package:extension`) | **PASS** | Executed immediately after committing on `feature-testing` (details reported in handover message)                                                                                              |

---

## 3. Distribution Artifacts (Local Only, Not Published)

- **Unpacked directory:** `dist/extension/`
- **Versioned ZIP:** `dist/savedue-extension-v1.0.0.zip` (`19,182` bytes, `10` entries, `manifest.json` at root)
- **Checksum file:** `dist/savedue-extension-v1.0.0.sha256`
- **SHA-256:** `be2a5c30104044ef9a930d68ca7200d3b1e8d7ff79a6f89c1a7af5df92e337bf`
- **Target origin:** `https://savedue.online` (exclusively)

---

## 4. Remaining Manual Pre-Release Checks

1. Interactive desktop GUI smoke test of native toolbar icon click and native right-click context menus (**Save current page to SaveDue** & **Save link to SaveDue**) on Google Chrome, Microsoft Edge, and Brave before publishing a GitHub Release.
2. No push, merge, GitHub Release publication, or deployment has been performed.
