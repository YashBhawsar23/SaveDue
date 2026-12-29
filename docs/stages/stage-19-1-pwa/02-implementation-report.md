# Stage 19.1 — Implementation Report

## Added Files

- `apps/web/public/manifest.webmanifest` — standards-compliant web app manifest (`id: "/"`, `name: "SaveDue"`, `short_name: "SaveDue"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `#fdf5e9`, 3 app icons + 4 shortcuts).
- `apps/web/public/icons/` — 8 PNG icons generated from the canonical SaveDue bookmark mark SVG via `scripts/generate-pwa-icons.mjs`:
  - `icon-192.png` (`192×192`, `6,505` B)
  - `icon-512.png` (`512×512`, `18,361` B)
  - `icon-maskable-512.png` (`512×512` maskable with safe-area padding, `6,223` B)
  - `apple-touch-icon.png` (`180×180` opaque `#fdf5e9`, `2,325` B)
  - `shortcut-save.png` (`96×96`, `2,633` B)
  - `shortcut-library.png` (`96×96`, `3,080` B)
  - `shortcut-dashboard.png` (`96×96`, `3,136` B)
  - `shortcut-reminders.png` (`96×96`, `4,070` B)
- `apps/web/public/offline.html` & `apps/web/public/offline.css` — branded, CSP-safe offline fallback (`You're offline.`, external stylesheet, zero inline scripts/styles, accessible `Try again` and `Return home` links).
- `apps/web/pwa/sw-template.js`, `apps/web/pwa/build-sw.mjs`, `apps/web/pwa/build-sw.d.mts` — lightweight static-only service worker template and deterministic SHA-256 Vite build emitter (`sw.js` = `12,351` B, 44 allowlisted paths; hashes worker template, cache policy constants, offline CSP, and all allowlisted assets).
- `apps/web/src/lib/pwa.ts` — `registerServiceWorker()`, `canRegisterServiceWorker()`, `detectStandaloneMode()`, `detectIosSafari()`, `usePwaInstall()`, `usePwaUpdate()`.
- `apps/web/src/components/pwa/PwaInstallCard.tsx` — `PwaInstallFooterButton` & `PwaInstallSettingsCard`.
- `apps/web/src/components/pwa/PwaUpdateBanner.tsx` — calm, dismissible top-flow update banner (`role="status"`, `aria-live="polite"`).
- `scripts/generate-pwa-icons.mjs` — reproducible icon generator using existing Playwright Chromium binary.
- `docs/decisions/0026-progressive-web-app-and-cache-policy.md` — Architecture Decision Record.
- Tests:
  - `apps/web/src/stage19-1-pwa.test.tsx` (11 unit/component/SW-sandbox tests)
  - `apps/api/src/stage19-1-pwa.test.ts` (Fastify production `dist` static serving & CSP test)
  - `tests/e2e/stage19-1-pwa.spec.ts` (real-browser production Fastify PWA E2E + Build A→B upgrade test)

## Modified Files

- `apps/web/vite.config.ts` — registered `saveDueServiceWorkerPlugin()` (`apply: "build"`).
- `apps/web/index.html` — added `theme-color`, `mobile-web-app-capable`, `apple-mobile-web-app-*`, `manifest`, `icon` (192 PNG), and `apple-touch-icon` links.
- `apps/web/src/main.tsx` — invoked `initPwaInstallListeners()` once at bootstrap (capturing `beforeinstallprompt` and `appinstalled` across all routes) and non-blocking `registerServiceWorker()` (production-only, secure-context gated).
- `apps/web/src/App.tsx` — mounted `<PwaUpdateBanner />` in normal flow above `<AppRoutes />` (zero overlap with Quick Save, drawers, or modals).
- `apps/web/src/components/home/HomeFooter.tsx` — rendered discreet `<PwaInstallFooterButton />` strictly when native install prompt is available.
- `apps/web/src/pages/AccountPages.tsx` — mounted `<PwaInstallSettingsCard />` inside `AccountOverviewPage`.
- `apps/api/src/app.ts` — added narrow `worker-src 'self'` and `manifest-src 'self'` directives to `PRODUCTION_HTML_CSP`.
- `apps/api/src/static-web.ts` — added `Service-Worker-Allowed: /` and `Cache-Control: no-cache` for `/sw.js`, `/manifest.webmanifest`, `/offline.html`, and `/offline.css`.
- `eslint.config.js` — added Node globals for `apps/web/pwa/**/*.mjs` and ServiceWorker globals for `apps/web/pwa/sw-template.js`.
- `docs/product/development-roadmap.md` — added Stage 19.1 and made Stage 20 dependent on Stage 19.1 approval.

## Production Footprint Impact

| Metric                        | Before (Baseline `2c06dc0`) | After (Stage 19.1)           | Delta                      |
| ----------------------------- | --------------------------- | ---------------------------- | -------------------------- |
| `apps/web/dist/index.html`    | `1.18 kB` (`0.67 kB` gz)    | `1.72 kB` (`0.81 kB` gz)     | `+0.54 kB` (`+0.14 kB` gz) |
| `index-*.js`                  | `328.54 kB` (`99.13 kB` gz) | `335.83 kB` (`101.42 kB` gz) | `+7.29 kB` (`+2.29 kB` gz) |
| `index-*.css`                 | `65.87 kB` (`12.29 kB` gz)  | `66.02 kB` (`12.35 kB` gz)   | `+0.15 kB` (`+0.06 kB` gz) |
| Modules transformed           | `260`                       | `263`                        | `+3`                       |
| Generated `dist/sw.js`        | —                           | `12,351 B` (~`12.1 kB`)      | New static worker          |
| Total PWA PNG icons (8)       | —                           | `46,333 B` (~`45.2 kB`)      | New static icons           |
| Dependencies (`package.json`) | unchanged                   | unchanged                    | **0 new dependencies**     |
| Database migrations           | `0001`–`0019`               | `0001`–`0019`                | **0 new migrations**       |

## Unchanged Subsystems

Authentication, 10-character password policy, session isolation, CSRF protections, beta allowlist, Quick Save lifecycle/logic, Library, search, AI enrichment, reminders, notifications, transactional emails, owner administration, Cloudflare scheduler, and Render configuration remain completely unchanged.
