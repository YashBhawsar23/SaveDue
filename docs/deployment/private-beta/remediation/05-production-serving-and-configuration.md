# 05 — Production Serving, Configuration and Render Blueprint

## 1. Single-Origin Static Serving (`DEPLOY-04`)

Implemented in `apps/api/src/static-web.ts` (zero new runtime dependencies) and registered in `apps/api/src/app.ts` when `SERVE_STATIC_WEB=true`:

- Serves compiled assets exclusively from `realpath(apps/web/dist)`.
- Fails API startup immediately if `apps/web/dist` or `index.html` is missing.
- Rejects path traversal (`..`, `.`), null bytes, backslashes, encoded separators (`%2f`, `%5c`, `%2e`, `%00`), non-regular files, and symlinks escaping `realRoot`.
- Unknown `/api/*` and operational routes always return JSON `404` (`code: "NOT_FOUND"`) with `cache-control: no-store` — never SPA HTML.
- Missing static asset paths (including `.map` files and `/assets/*`) return `404`, never `index.html`.
- Non-`GET`/`HEAD` requests to SPA paths return HTTP `405 METHOD_NOT_ALLOWED`.
- Cache headers: content-hashed `/assets/*` served with `public, max-age=31536000, immutable`; `index.html` served with `no-cache`.

## 2. Production Vite Build Defect Found and Fixed

During headless Chromium verification of the compiled single-origin bundle, the initial build crashed with `M.jsxDEV is not a function` and embedded absolute source paths (`F:/saved-resources/...`).

- **Root cause:** `apps/web/vite.config.ts` set `envDir: repoRoot` unconditionally for both `serve` and `build`. Under Vite `8.4.5`, reading root `.env` (`NODE_ENV=development`) during `vite build` caused the Oxc JSX transform to emit `react/jsx-dev-runtime` (`jsxDEV`), while `define: { "process.env.NODE_ENV": '"production"' }` stripped `exports.jsxDEV` from the runtime.
- **Fix:** Scoped `envDir: repoRoot` to `command === "serve"` only (`envDir: false` during `command === "build"`), alongside `define: { "process.env.NODE_ENV": JSON.stringify("production") }` and `build: { sourcemap: false }`.
- **Result:** JS bundle shrank from `484.96 kB` (`129.40 kB` gzip) to `424.82 kB` (`121.79 kB` gzip), build time dropped to `445ms`, and post-build scan found **zero** `jsxDEV`, `jsx-dev-runtime`, or `saved-resources` path markers.

## 3. Configuration and Render Blueprint (`DEPLOY-06`)

- **`apps/api/src/config.ts`:**
  - Rejects conflicting `PORT` and `API_PORT` values.
  - Production defaults: `API_HOST="0.0.0.0"`, `SERVE_STATIC_WEB=true`, `API_DOCS_ENABLED=false`.
  - `apps/api/src/index.ts` `isConfigError` classifies `Invalid production DATABASE_URL:` and `Invalid static web configuration:` as clean startup configuration failures.
- **Root `package.json`:** Added `"start": "node apps/api/dist/index.js"` and `"db:migrate:prod": "node scripts/db-migrate-prod.mjs"`.
- **`.env.example`:** Updated with non-secret placeholder entries for Brevo, beta allowlist, static serving, and Render `PORT`.
- **`render.yaml`:** Single free-tier Node.js web service (`plan: free`, `autoDeploy: false`, `NODE_VERSION: "26.15.1"`, `healthCheckPath: /health` so idle checks never wake Neon Free, placeholder `sync: false` secrets).
- **Proxy trust (`DEPLOY-05`):** `AUTH_TRUST_PROXY` remains `false` because Render does not publish static inbound proxy CIDRs. Shared-proxy fallback keeps authentication rate limiting fail-closed against spoofed `X-Forwarded-For` headers (verified in integration tests).

## 4. Cloud Verification Status

- Real Render Free cold-start latency, 15-minute idle spin-down, `PORT` binding in Render's container runtime, and HTTPS termination via Render's edge proxy are **NOT VERIFIED** pending controlled cloud provisioning.
