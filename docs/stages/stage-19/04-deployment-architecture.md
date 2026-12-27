# Stage 19 — Deployment Architecture

## 1. Single-Origin Production Topology

```text
Browser (HTTPS)
   │
   ▼
Render Free Web Service (`savedue-private-beta`, Singapore, 512 MB RAM, Node 26.15.1)
   ├── Static Web (`apps/web/dist`, immutable `/assets/*`, `no-cache` `index.html`)
   ├── Fastify API (`apps/api/dist/index.js`)
   │     ├── `/health` (liveness, no DB) & `/ready` (bounded DB probe)
   │     ├── `/api/auth/*` (Better Auth, scrypt concurrency gate, beta allowlist)
   │     ├── `/api/*` (resources, search, related, reminders, notifications, dashboard)
   │     ├── `/api/owner/*` (disabled until OWNER_ADMIN_ENABLED=true; read-only role)
   │     ├── `/internal/worker/dispatch` (hidden from OpenAPI, Bearer secret, mutex + cooldown)
   │     └── `/internal/ops/metrics` (hidden from OpenAPI, Bearer secret, aggregate-only)
   │           │
   │           └── spawns on demand (`--max-old-space-size=160`, sanitized env, exit on idle)
   │                 └── Worker (`apps/worker/dist/index.js --mode=batch|cleanup`)
   │                       ├── HTML parse inside bounded `worker_threads` (`linkedom` + `Readability`)
   │                       ├── Optional Groq AI adapter (ZDR required; disabled by default)
   │                       └── Brevo reminder email adapter (<= 100/day)
   │
   ├── Neon Free PostgreSQL 18 (`sslmode=verify-full`, TLS >= 1.2)
   │     ├── `saved_resources_migrator` (local/manual DDL only, owns schema `app`)
   │     ├── `saved_resources_app` (API runtime DML, FORCE RLS)
   │     ├── `saved_resources_worker` (queue/extraction/enrichment/notification DML)
   │     └── `saved_resources_owner` (SELECT on 4 columns of `app.users` only)
   │
   └── External Triggers
         └── Cloudflare Workers Free Cron (recommended) -> `POST /internal/worker/dispatch`
```

## 2. Key Architectural Safeguards

- **Same-origin security:** Serving `apps/web/dist` directly from Fastify eliminates cross-origin credentialed cookies, keeps strict CSP headers unified, and ensures unknown `/api/*` and `/internal/*` paths always return JSON `404` (`cache-control: no-store`), never `index.html`.
- **Database role isolation:** The API pool connects as `saved_resources_app`, the spawned worker receives only `DATABASE_WORKER_URL` (`saved_resources_worker`), the optional ops queue reader opens a 1-connection `workerPool` verified restricted at startup, and the optional owner admin console uses `saved_resources_owner`. `DATABASE_MIGRATION_URL` is **never** stored on Render.
- **Process isolation on 512 MB RAM:** Spawning the worker child sequentially with `WORKER_CONCURRENCY=1`, `EXTRACTION_CONCURRENCY=1`, and `--max-old-space-size=160` guarantees the child's memory is reclaimed by the OS on exit and prevents leaking API secrets (`BETTER_AUTH_SECRET`, `BREVO_API_KEY`, `DATABASE_URL`, `DATABASE_OWNER_URL`, `WORKER_DISPATCH_SECRET`, `OPS_METRICS_SECRET`) into extraction/parser execution.
- **TLS enforcement:** `validateProductionDatabaseUrl()` and `pool.ts` require `sslmode=verify-full`, forbid `ssl` query ambiguity or `uselibpqcompat`, and enforce `rejectUnauthorized: true` + `minVersion: "TLSv1.2"`.
- **Render `NODE_ENV=production` build safety:** `render.yaml` explicitly uses `buildCommand: npm ci --include=dev && npm run build` so TypeScript/Vite devDependencies remain available during the build phase while `npm start` executes `node apps/api/dist/index.js` cleanly.
