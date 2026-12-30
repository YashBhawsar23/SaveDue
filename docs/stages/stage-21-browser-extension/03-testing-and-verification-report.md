# Stage 21 — Testing & Verification Report

- **Date:** 2026-12-30
- **Branch:** `feature-testing`
- **Baseline:** `156dd66`

---

## 1. Automated Verification Summary

| Check                                                     | Result   | Details                                                                                                                                                         |
| --------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prettier (`--check --end-of-line auto`)                   | **PASS** | All Stage 21 source, test, script, and doc files                                                                                                                |
| ESLint (`npm run lint`)                                   | **PASS** | `0` errors, `0` warnings across all workspaces including `apps/extension`                                                                                       |
| Typecheck (`npm run typecheck`)                           | **PASS** | All 6 workspaces (`shared`, `database`, `api`, `worker`, `web`, `extension`)                                                                                    |
| Production build (`npm run build`)                        | **PASS** | `web` built in `3.11s` (`index-DcXgNPaq.js` `337.98 kB` / `102.27 kB` gzip); `extension` built in `216ms`                                                       |
| Extension packaging (`npm run package:extension`)         | **PASS** | `10` entries, `30,107` B uncompressed (`29.4 KB`), `18,889` B ZIP (`18.4 KB`), deterministic SHA-256 verified identical across consecutive runs                 |
| Unit & component suite (`npx vitest run --maxWorkers=2`)  | **PASS** | **`72/72` files, `537/537` tests** (`153.91s`), up from `69/69` files / `517/517` tests                                                                         |
| PostgreSQL integration suite (`npm run test:integration`) | **PASS** | **`24/24` files, `130/130` tests** (`294.17s`)                                                                                                                  |
| Playwright E2E suite (existing `17` tests)                | **PASS** | `17/17` existing tests passed in `task-16183` (including `auth.spec.ts`, `quick-save.spec.ts`, `stage13.spec.ts`, `stage13-1.spec.ts`, `stage19-1-pwa.spec.ts`) |
| Playwright E2E suite (`stage21-extension.spec.ts`)        | **PASS** | `2/2` passed in `task-16199` (`38.4s`) after replacing a flaky `isVisible()` check on lazy Quick Save with `await expect(minimiseBtn).toBeVisible()`            |
| Dependency audit (`npm audit --audit-level=low`)          | **PASS** | `found 0 vulnerabilities`                                                                                                                                       |
| `git diff --check`                                        | **PASS** | Zero whitespace/conflict issues                                                                                                                                 |

---

## 2. New Stage 21 Automated Test Coverage

- **`packages/shared/src/capture-handoff.test.ts` (7 tests):** Valid `http`/`https` round-trips, restricted schemes (`chrome://`, `edge://`, `brave://`, `file://`, `javascript:`, `data:`, `blob:`, `mailto:`, `ftp:`), embedded credentials, control chars, length limits, case-insensitive / collapsed-slash sensitive SaveDue path blocking, single-decode protection against `javascript%253Aalert(1)`, malformed/oversized fragments, legitimate `%25` preservation, and preview truncation.
- **`apps/extension/tests/extension.test.ts` (8 tests):** Minimal manifest permissions & CSP check, negative validator checks (`cookies`, `history`, `<all_urls>`), idempotent context menu registration, hyperlink-strict `savedue-save-link` capture, `#invalid=1` safe marker dispatch, popup-to-tab fallback, plain-text untrusted title rendering (`<img src=x onerror=alert(1)>`), restricted page UI, and sensitive SaveDue URL refusal.
- **`apps/web/src/capture-page.test.tsx` (5 tests):** Prompt `#url` fragment scrubbing, double-submit prevention, unauthenticated sign-in continuation without `returnTo` URL leakage and zero auto-save after auth, account-switch wiping private notes/drafts, duplicate-link link + offline/network draft preservation, and `ExtensionGuidePage` rendering without broken download links.
- **`tests/e2e/stage21-extension.spec.ts` (2 tests):** Real unpacked MV3 extension loading in full Chromium (`channel: "chromium"`), service worker startup, popup CSP/console/axe checks, unauthenticated `/capture` fragment scrub & `BroadcastChannel` continuation, private note + timezone-aware reminder save, duplicate-link UI, `320px` & `460px` responsiveness, Account Settings → `/extension` guide navigation & axe scan, and multi-user isolation (Bob cannot see Alice's saved link or note).

---

## 3. Issues Found & Resolved During Verification

1. `CapturePage.tsx` passed `fallbackById` instead of `resolvedById` to `CategorySelect`/`TagSelector` and omitted `idPrefix="capture"` on `TagSelector` — fixed before build.
2. `capture-page.test.tsx` omitted `cleanup()` in `afterEach` — added `cleanup()`.
3. `settings-and-icons.test.tsx` asserted the previous 6 Account Settings `<h2>` headings — updated to include `"Browser extension"` between `"Install SaveDue"` and `"Delete account"`.
4. `stage21-extension.spec.ts` initially launched Playwright's default headless shell (which does not load MV3 extensions) — switched to `channel: "chromium"` for the extension context test.
5. `stage21-extension.spec.ts` raced `isVisible()` against lazy-mounted `QuickSavePanel` on `/settings` — replaced with `await expect(minimiseBtn).toBeVisible()`.
6. **Note on test run:** `task-16183` ran `18/19` E2E tests green (`1` failure on item #5); `task-16199` re-ran `stage21-extension.spec.ts` green (`2/2`), giving full coverage across all `19` E2E tests without modifying any application code between runs.
