# Stage 21 — Final Release Readiness Report

- **Date:** 2026-12-30
- **Branch:** `feature-testing`
- **Starting baseline:** `156dd66`
- **Extension version:** `1.0.0` (Manifest V3)
- **Status:** **READY FOR INDEPENDENT REVIEW** (no push, merge, extension publication, or deploy performed)

---

## 1. Acceptance Criteria Assessment

| Criterion                                                   | Status      | Notes                                                                                                                                                                                                                        |
| ----------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manually installable without developer account              | **PASS**    | `dist/extension/` & `dist/savedue-extension-v1.0.0.zip` (`manifest.json` at root) with SHA-256 checksum.                                                                                                                     |
| Capture active webpage from toolbar popup                   | **PASS**    | Branded `360px` popup, reads active tab on user click, validates URL, opens first-party `/capture#url=…`.                                                                                                                    |
| Right-click current page & hyperlink capture                | **PASS**    | Idempotent `contextMenus` registration; `savedue-save-link` strictly captures `info.linkUrl`.                                                                                                                                |
| First-party capture with notes, tags, categories, reminders | **PASS**    | Reuses existing SaveDue components, `UserQueryProvider`, and `resourcesApi.create()`.                                                                                                                                        |
| Existing auth without exposing credentials                  | **PASS**    | Zero cookie access, zero tokens, zero `returnTo` URL leakage, zero auto-save after sign-in.                                                                                                                                  |
| Zero unnecessary permissions or background tracking         | **PASS**    | Only `["activeTab", "contextMenus"]`, `connect-src 'none'`, zero content scripts, zero polling.                                                                                                                              |
| Existing application & PWA lifecycle preserved              | **PASS**    | Natural SW waiting lifecycle (`1688c38`) intact; `17/17` existing E2E, `24/24` integration, `72/72` unit suites green.                                                                                                       |
| No unauthorised cross-account saves                         | **PASS**    | `key={account.user.id}` clears account-bound drafts on switch; `expectedAuthContext` enforced; verified Alice vs Bob in E2E.                                                                                                 |
| Package under 500 KB, zero paid infrastructure              | **PASS**    | `30,107` B uncompressed (`29.4 KB`), `18,889` B ZIP (`18.4 KB`); `0` new dependencies; `0` new servers/cost.                                                                                                                 |
| Real-browser verification                                   | **PARTIAL** | **Chromium, Microsoft Edge, and Brave verified** (service worker + popup + `0` console errors). Google Chrome desktop executable was not installed on this host (`NOT VERIFIED`, expected identical Chromium MV3 behaviour). |
| Installation guide & documentation                          | **PASS**    | All 7 docs under `docs/stages/stage-21-browser-extension/`, screenshots, and in-app `/extension` guide linked from Account Settings.                                                                                         |
| Release-blocking defects                                    | **PASS**    | Zero remaining release-blocking issues.                                                                                                                                                                                      |

---

## 2. Distribution Artifacts (Local Only, Not Published)

- **Unpacked directory:** `dist/extension/`
- **Versioned ZIP:** `dist/savedue-extension-v1.0.0.zip` (`18,889` bytes, `10` entries, `manifest.json` at root)
- **Checksum file:** `dist/savedue-extension-v1.0.0.sha256`
- **SHA-256:** `6def1bdbd6958ba52f553366daf43d9d801c410ae46f93fdd19df8de89243f16` (verified deterministic across two consecutive builds)

---

## 3. Known Limitations & Post-Approval Actions

1. **Google Chrome desktop manual smoke check:** Test loading `dist/extension/` on a desktop Google Chrome installation before publishing a GitHub Release.
2. **Manual unpacked updates:** Unpacked extensions do not auto-update from a browser store and may be restricted by managed enterprise/school policies.
3. **Browser-local history:** Initial navigation URLs including `#url=…` may appear briefly in local browser history until cleared, even though fragments are never transmitted in HTTP requests or `Referer` headers.
4. **No public download link yet:** `/extension` intentionally omits a ZIP download link until this stage is approved and a release asset is published.
5. **Visual note:** Interactive **Save link** / **Open in SaveDue** popup flows are verified in unit tests and real-browser `/capture` E2E; `01-extension-popup-restricted.png` shows the real Chromium extension popup rendered outside an active webpage tab (restricted state).

---

## 4. Independent Review Gate

All work remains exclusively on local branch `feature-testing`. Do not push, merge, publish the GitHub Release ZIP, or deploy until independent review approves Stage 21.
