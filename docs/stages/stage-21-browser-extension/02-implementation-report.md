# Stage 21 — Implementation Report

- **Date:** 2026-12-30
- **Branch:** `feature-testing`
- **Baseline:** `156dd66`
- **Extension version:** `1.0.0` (Manifest V3)

---

## 1. Completed Milestones

- **Stage 21.1 — Foundation:** Created `apps/extension/` workspace (`@saved-resources/extension`) with zero new npm dependencies, strict TypeScript (`src/chrome.d.ts`), Vite multi-entry build (`popup.html` + `background.js`), canonical brand PNG icons (`16`, `32`, `48`, `128` px generated from `apps/web/public/icons/icon-512.png`), minimal MV3 manifest (`["activeTab", "contextMenus"]`), restrictive CSP (`connect-src 'none'`), and branded `360px` popup UI.
- **Stage 21.2 — Capture Integration:** Implemented shared URL validation and single-decode fragment handoff (`packages/shared/src/capture-handoff.ts`), idempotent right-click context menus (`Save current page to SaveDue` and `Save link to SaveDue`), compact popup window launcher (`460×680`) with normal-tab fallback, and the first-party `/capture` page (`apps/web/src/pages/CapturePage.tsx`) reusing existing `FormField`, `TextInput`, `TextArea`, `Button`, `Alert`, `Badge`, lazy `CategorySelect`, lazy `TagSelector`, lazy `ReminderFormFields`, `UserQueryProvider`, and `resourcesApi.create()`.
- **Stage 21.3 — Authentication & Hardening:** Preserved pending URL strictly in memory without forwarding through `/sign-in?returnTo=...`, added `Sign in in new tab` + `I've signed in — continue` (plus automatic `BroadcastChannel` refresh), never auto-saves after authentication, clears account-bound drafts immediately when `account.user.id` changes (`key={account.user.id}` + render-phase switch banner), handles HTTP `401` and `409 SESSION_CONTEXT_MISMATCH`, rejects sensitive SaveDue auth/account/settings/capture paths, suppresses floating Quick Save on `/capture`, and renders all untrusted titles/URLs strictly as plain text.
- **Stage 21.4 — Verification:** Added unit/component tests (`packages/shared/src/capture-handoff.test.ts`, `apps/extension/tests/extension.test.ts`, `apps/web/src/capture-page.test.tsx`), updated Account Settings heading test (`apps/web/src/settings-and-icons.test.tsx`), added real-browser unpacked extension E2E test (`tests/e2e/stage21-extension.spec.ts`), captured screenshots, and verified unpacked loading in Chromium, Microsoft Edge, and Brave.
- **Stage 21.5 — Distribution Readiness:** Built deterministic packaging script (`scripts/package-extension.mjs`) emitting `dist/extension/`, `dist/savedue-extension-v1.0.0.zip`, and `dist/savedue-extension-v1.0.0.sha256`, plus in-app installation guide (`apps/web/src/pages/ExtensionGuidePage.tsx` at `/extension`) linked from Account Settings (`Browser extension` card).

---

## 2. Files Added & Modified

### Added

- `packages/shared/src/capture-handoff.ts` & `packages/shared/src/capture-handoff.test.ts`
- `apps/extension/package.json`, `tsconfig.json`, `vite.config.ts`, `popup.html`
- `apps/extension/public/manifest.json` & `apps/extension/public/icons/icon-{16,32,48,128}.png`
- `apps/extension/src/chrome.d.ts`, `lib/config.ts`, `lib/capture.ts`, `background/service-worker.ts`, `popup/popup.css`, `popup/popup.ts`
- `apps/extension/tests/extension.test.ts`
- `apps/web/src/pages/CapturePage.tsx`, `apps/web/src/pages/ExtensionGuidePage.tsx`, `apps/web/src/capture-page.test.tsx`
- `scripts/package-extension.mjs`
- `tests/e2e/stage21-extension.spec.ts`
- `docs/stages/stage-21-browser-extension/*` (reports & screenshots)

### Modified

- `packages/shared/package.json` & `packages/shared/src/index.ts` (added `./capture-handoff` export)
- `apps/web/src/App.tsx` (lazy routes & page titles for `/capture` and `/extension`)
- `apps/web/src/components/quick-save/quick-save-context.ts` (suppressed floating Quick Save on `/capture`)
- `apps/web/src/pages/AccountPages.tsx` (added `Browser extension` card linking to `/extension`)
- `apps/web/src/settings-and-icons.test.tsx` (updated expected Account Settings `<h2>` order)
- `eslint.config.js` (added `apps/extension/**/*.ts` environment globals)
- `vitest.config.ts` (added `extension` test project)
- `package.json` (added `build:extension`, `package:extension`, and included extension in `build`)

---

## 3. Preserved Baseline & Size Impact

- **Backend & DB:** Zero backend API changes, zero migrations, zero dependency additions, zero `package-lock.json` changes.
- **PWA lifecycle:** Preserved natural browser service worker waiting lifecycle (`1688c38`). `/capture` and `/extension` are excluded from `PwaUpdateBanner` and from SW document caching.
- **Web bundle impact:** Main entry `index-*.js` changed from `337.28 kB` (`102.07 kB` gzip) to `337.98 kB` (`102.27 kB` gzip) — **`+0.20 kB` gzipped**. `CapturePage` (`17.65 kB` / `6.28 kB` gzip) and `ExtensionGuidePage` (`8.70 kB` / `2.62 kB` gzip) are lazily split.
- **Extension package size:** **`30,107` bytes uncompressed (`29.4 KB`)**, **`18,889` bytes ZIP (`18.4 KB`)** — over 17× below the `500 KB` budget.
