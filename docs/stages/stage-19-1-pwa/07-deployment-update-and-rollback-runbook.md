# Stage 19.1 — Deployment, Update, and Rollback Runbook

## Deployment Requirements

No new cloud services, secrets, environment variables, or database migrations are required.

- Standard Render build command (`npm run build`) automatically runs Vite's `saveDueServiceWorkerPlugin()` and emits `apps/web/dist/sw.js` with a deterministic SHA-256 `BUILD_VERSION`.
- Standard Fastify startup serves:
  - `/sw.js` with `Content-Type: text/javascript; charset=utf-8`, `Cache-Control: no-cache`, and `Service-Worker-Allowed: /`
  - `/manifest.webmanifest` with `Content-Type: application/manifest+json; charset=utf-8` and `Cache-Control: no-cache`
  - `/offline.html` and `/offline.css` with `Cache-Control: no-cache`
  - `/assets/*` with `Cache-Control: public, max-age=31536000, immutable`
  - `/icons/*.png` with `Content-Type: image/png` and `Cache-Control: no-cache`
  - `PRODUCTION_HTML_CSP` with `worker-src 'self'` and `manifest-src 'self'`

## Normal Update Lifecycle (Build A → Build B)

1. A new deployment updates `dist/index.html`, new content-hashed `/assets/*`, and `dist/sw.js` (new `BUILD_VERSION`).
2. Existing open tabs keep running Build A safely (old assets stay in `savedue-static-<hashA>`).
3. The browser downloads the new `/sw.js` (`updateViaCache: "none"`), precaches Build B's exact static allowlist into `savedue-static-<hashB>`, and leaves Build B in **`waiting`**.
4. Open clients detect `waiting` and show the calm dismissible banner: `A new version of SaveDue is ready. Save your work and reopen SaveDue to update.` No auto-reload occurs and unsaved drafts stay safe.
5. Fresh page loads get Build B's `index.html` from the network; because Build B's hashed asset paths are absent from Build A's allowlist, Build A's worker bypasses them straight to the network (zero mixed-version failure).
6. Once all Build A clients close and SaveDue reopens, Build B activates and deletes obsolete `savedue-static-*` caches while preserving any unrelated origin caches.

## Emergency Service Worker Retirement (Kill Switch / Rollback)

> **Critical:** Simply deleting `/sw.js` from the server does **not** reliably unregister already-installed service workers! Browsers keep running the last installed worker when `/sw.js` returns `404`.

To cleanly retire the SaveDue service worker across all installed clients:

1. Replace the emitted `/sw.js` with a minimal **self-unregistering kill-switch worker** (same path `/sw.js`, served with `Cache-Control: no-cache` and `Service-Worker-Allowed: /`):

   ```js
   self.addEventListener("install", () => {
     self.skipWaiting();
   });
   self.addEventListener("activate", (event) => {
     event.waitUntil(
       caches
         .keys()
         .then((keys) =>
           Promise.all(
             keys.filter((k) => k.startsWith("savedue-static-")).map((k) => caches.delete(k)),
           ),
         )
         .then(() => self.registration.unregister()),
     );
   });
   ```

2. Remove the `registerServiceWorker()` call in `apps/web/src/main.tsx` and redeploy so new visits do not re-register.
3. Verify via curl: `GET /sw.js` returns HTTP `200`, `Cache-Control: no-cache`, and the kill-switch body.
4. Once telemetry/manual checks confirm clients have cycled, the kill-switch file may be kept in place for several weeks before removal.
5. **Application rollback without retiring PWA:** Redeploy the previous approved commit on Render; the older build emits its deterministic `BUILD_VERSION`, which installs as a fresh waiting worker and cleans up the rolled-back `savedue-static-*` cache on reopen.
