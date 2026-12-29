# Stage 19.1 — PWA Architecture and Scope

- **Stage:** 19.1 — Progressive Web App Implementation and Verification
- **Branch:** `feature-testing` (starting baseline: `2c06dc0`)
- **ADR:** [`docs/decisions/0026-progressive-web-app-and-cache-policy.md`](../../decisions/0026-progressive-web-app-and-cache-policy.md)
- **Status:** Implemented locally pending independent review and physical-device verification

## Goals

Allow users to install SaveDue on supported mobile and desktop devices, launch it in standalone display mode, use app shortcuts to reach core routes quickly, receive safe non-disruptive update notices, and see a clear branded offline screen when disconnected — with **zero new dependencies**, **zero new backend services**, **zero recurring cost**, and **strict zero-private-data caching**.

## Scope

### Included

- Web app manifest (`apps/web/public/manifest.webmanifest`) with stable non-account `id: "/"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, canonical brand colours (`#fdf5e9`), `lang: "en"`, `orientation: "any"`, branded icons, and 4 route shortcuts.
- Reproducible icon generation script (`scripts/generate-pwa-icons.mjs`) producing 8 PNG icons from the canonical SaveDue bookmark mark SVG.
- Metadata in `apps/web/index.html` (`theme-color`, `manifest`, `apple-touch-icon`, `mobile-web-app-capable`, `apple-mobile-web-app-*`).
- Zero-dependency Vite `writeBundle`/`closeBundle` plugin (`apps/web/pwa/build-sw.mjs` + `apps/web/pwa/sw-template.js`) emitting `dist/sw.js` with deterministic SHA-256 build versioning and exact static asset allowlist.
- Branded, strictly CSP-safe offline fallback (`apps/web/public/offline.html` + `apps/web/public/offline.css`).
- Narrow CSP additions (`worker-src 'self'`, `manifest-src 'self'`) in `apps/api/src/app.ts`.
- Explicit `Service-Worker-Allowed: /` and `Cache-Control: no-cache` headers for `/sw.js`, `/manifest.webmanifest`, `/offline.html`, and `/offline.css` in `apps/api/src/static-web.ts`.
- Subtle, capability-gated installation UI (`PwaInstallFooterButton` in `HomeFooter.tsx`, `PwaInstallSettingsCard` in `AccountPages.tsx`) and calm update banner (`PwaUpdateBanner` in `App.tsx`).
- Unit, backend static-serving integration, and real-browser production PWA E2E verification (including Build A → Build B update lifecycle and Cache Storage canary audit).

### Explicitly Excluded / Deferred

- **Web Share Target (`POST /share-target`):** Deferred after Phase I security/feasibility evaluation (see ADR-0026 and `05-security-assessment.md`).
- **Browser push notifications:** Out of scope.
- **Offline resource storage / offline creation / Background Sync:** Out of scope (no IndexedDB or offline mutation queue).
- **Database migrations:** None required or introduced.
- **App store publishing / TWA / Capacitor wrappers:** Out of scope.
