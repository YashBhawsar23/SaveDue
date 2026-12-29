# Stage 19.1 — Stage 20 Handover

## Summary for Stage 20 (Final Acceptance, Deployment and Launch)

Stage 19.1 is implemented locally on `feature-testing` pending independent review and explicit owner approval.

### Ready for Stage 20 Inclusion

- Standards-compliant web app manifest, 8 canonical branded PNG icons, and Apple touch metadata.
- Lightweight static-only build-integrated service worker (`10.3 kB`, 44 exact allowlisted paths, zero `index.html`/API caching, zero private storage).
- Branded CSP-safe offline fallback (`offline.html` + `offline.css`, zero inline script/style).
- Subtle capability-gated install controls (`HomeFooter`, `AccountOverviewPage`) and manual iOS Safari guidance.
- Safe waiting update lifecycle with calm dismissible banner (draft-preserving, zero forced reload).
- Fastify CSP (`worker-src 'self'`, `manifest-src 'self'`) and `Service-Worker-Allowed: /` headers.
- Real-browser production Fastify PWA E2E test suite with Cache Storage privacy canary verification and Build A → Build B upgrade check.

### Deferred Beyond Stage 19.1 / Initial Launch

- **Web Share Target** (`POST /share-target`) — deferred cleanly per ADR-0026.
- **Browser push notifications**, **offline resource reading/creation**, and **Background Sync** — deferred/out of scope.
- Previously deferred roadmap items remain deferred: **Stage 14** (import/export), **Stage 15** (browser extension), and **semantic embeddings/`pgvector`** (Stage 16).

### Required Stage 20 Owner Verification Gates

1. Approve Stage 19.1 PWA launch scope (static installable PWA, deferred Web Share Target).
2. After deploying to production HTTPS, execute the physical-device verification checklist in `06-installation-and-device-compatibility.md` on Chrome (Android), Safari (iPhone/iPad), Chrome (Windows), and Edge (Windows).
3. Verify production headers on live origin:
   - `GET /manifest.webmanifest` → `200`, `application/manifest+json; charset=utf-8`, `no-cache`
   - `GET /sw.js` → `200`, `text/javascript; charset=utf-8`, `no-cache`, `service-worker-allowed: /`
   - `GET /offline.html` → `200`, strict CSP with `worker-src 'self'; manifest-src 'self'`
4. Confirm kill-switch retirement procedure (`07-deployment-update-and-rollback-runbook.md`) is understood before public launch.
