# ADR-0026: Lightweight Progressive Web App, Strict Cache Allowlist, and Deferred Web Share Target

- **Status:** Accepted (Stage 19.1 — pending independent review)
- **Date:** 2026-12-29
- **Context:** SaveDue Stage 19.1 — Progressive Web App Implementation and Verification

## Context

SaveDue is deployed as a single-origin HTTPS application served by Fastify (`apps/api/src/static-web.ts`) on Render Free, with a React + TypeScript + Vite 8 frontend (`apps/web`), Better Auth cookie sessions, strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'`), PostgreSQL/Neon with `FORCE ROW LEVEL SECURITY`, and a strict ₹0/\$0 recurring infrastructure constraint.

Stage 19.1 adds installability, branded icons, a standalone launch experience, app shortcuts, a branded offline fallback, and safe update notifications while strictly preserving authentication, account isolation, Quick Save behaviour, dirty-form protection, and zero-cost hosting.

## Decision

### 1. Zero-dependency build-integrated service worker

We implement a lightweight custom Vite `writeBundle` plugin in `apps/web/vite.config.ts` that compiles `apps/web/pwa/sw-template.js` into `apps/web/dist/sw.js` with:

- Deterministic SHA-256 build version derived from all emitted static assets, icons, `manifest.webmanifest`, `offline.html`, and `offline.css`.
- Exact `ALLOWED_PATHS` static allowlist generated strictly from build outputs (no runtime wildcard matching).
- Strict separation of concerns: **no large PWA plugin**, **no Workbox runtime**, **no external scripts**, **no new runtime or dev dependencies**.

### 2. Strict static-only cache and privacy policy

- **Permitted in Cache Storage (`savedue-static-<buildVersion>`):** versioned/hashed `/assets/*` JS & CSS bundles, `/icons/*.png`, `/manifest.webmanifest`, `/offline.html`, and `/offline.css`.
- **Excluded from Cache Storage:** `/`, `/index.html`, all document navigations, `/api/*`, `/internal/*`, `/health`, `/ready`, `/docs/*`, `/openapi.json`, all non-`GET` methods, any URL with query strings, any request with an `Authorization` header, cross-origin requests, redirects, opaque responses, non-200 responses, and any response marked `private` or `no-store`.
- **No offline mutations or private storage:** zero IndexedDB, zero `localStorage`/`sessionStorage` caching of user data, zero background sync, and zero Web Push.
- **Offline navigation fallback:** network-first for all `GET` navigations; returns `/offline.html` (with HTTP `503`) only when the underlying `fetch()` rejects with a genuine network error. HTTP `401`, `403`, `404`, and `500` responses always pass through untouched.
- **CSP-compliant offline screen:** `/offline.html` uses external `/offline.css` and an inline bookmark SVG with `<a href="">Try again</a>` — zero inline `<script>` or `<style>` blocks, so it renders cleanly under Fastify's strict `style-src 'self'; script-src 'self'` CSP.

### 3. Safe waiting update lifecycle

- New service workers do **not** call `self.skipWaiting()` automatically and do **not** force page reloads across active tabs.
- When a new worker finishes installing while an older controller is active, the UI displays a calm, dismissible notice (`A new version of SaveDue is ready. Save your work and reopen SaveDue to update.`).
- Users keep all unsaved forms, private notes, and Quick Save drafts intact.
- Obsolete `savedue-static-*` caches are pruned during `activate` only; unrelated origin caches are never touched.

### 4. Branded icons generated reproducibly from the canonical SVG

A reproducible script (`scripts/generate-pwa-icons.mjs`) renders the canonical SaveDue yellow bookmark mark SVG into crisp PNG icons (`192×192`, `512×512`, `maskable 512×512` with safe-area padding, `180×180` opaque Apple touch icon, and `96×96` shortcut icons) using the already-installed Playwright Chromium binary.

### 5. Web Share Target — Explicitly Deferred

Web Share Target (`POST /share-target`) was evaluated against SaveDue's security and privacy constraints:

- Placing shared URLs/text in query strings, redirects, history, logs, Cache Storage, or persistent browser storage violates SaveDue's privacy policy.
- Holding transient payloads in Fastify backend memory adds cross-request state, CSRF/origin complexity, and restart fragility on Render Free.
- Holding transient payloads solely in service worker memory risks silent loss during Chromium worker suspension, particularly across cold starts and signed-out authentication redirects, creating cross-account leakage risks if not bound to an active authenticated session client.

Because Stage 19.1 does not require Web Share Target for core PWA installation and a safe, reliable transient handoff cannot be guaranteed without disproportionate complexity or weakening existing invariants, **Web Share Target is deferred** pending a future dedicated design review.

### 6. Fastify static serving and CSP alignment

- `apps/api/src/app.ts` adds narrow `worker-src 'self'` and `manifest-src 'self'` directives to `PRODUCTION_HTML_CSP` without introducing `'unsafe-inline'`, `'unsafe-eval'`, or wildcards.
- `apps/api/src/static-web.ts` adds `Service-Worker-Allowed: /` and `Cache-Control: no-cache` for `/sw.js`, and preserves `no-cache` for `/manifest.webmanifest`, `/offline.html`, `/offline.css`, and `index.html`, `public, max-age=31536000, immutable` for `/assets/*`, and `no-store` for API/internal routes.

## Consequences

- **Positive:** Zero new npm dependencies; minimal bundle impact; deterministic build-versioned caches; zero private data ever enters Cache Storage; zero risk of mixed-version lazy chunks or lost drafts during deploys; works cleanly on Render Free.
- **Trade-offs:** Users must reopen SaveDue (or close all tabs) to activate a waiting update; offline resource reading/creation and Web Share Target are intentionally deferred; native Android/iOS installation requires manual verification on physical devices over production HTTPS.
