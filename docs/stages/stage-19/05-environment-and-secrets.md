# Stage 19 — Environment Variables and Secrets Matrix

All production secrets (`sync: false` in `render.yaml`) MUST be generated locally with CSPRNG randomness (`>= 32` characters for secret tokens) and entered strictly in the Render Dashboard. **Never commit real `.env` files, paste secrets into chat, or include `DATABASE_MIGRATION_URL` on Render.**

## 1. Core API & Single-Origin Runtime

| Variable                    | Where Set          | Required | Default / Blueprint Value | Notes                                                                      |
| --------------------------- | ------------------ | -------- | ------------------------- | -------------------------------------------------------------------------- |
| `NODE_ENV`                  | Render             | Yes      | `production`              | Disables `.env` auto-loading; enforces TLS & `Secure` cookies.             |
| `NODE_VERSION`              | Render             | Yes      | `26.15.1`                 | Matches `.nvmrc`.                                                          |
| `LOG_LEVEL`                 | Render             | No       | `info`                    | Structured redacted JSON logs.                                             |
| `API_HOST`                  | Render             | Yes      | `0.0.0.0`                 | Required for Render port binding.                                          |
| `API_PORT` / `PORT`         | Render             | Yes      | Provided by Render        | Fastify binds to Render's injected port.                                   |
| `SERVE_STATIC_WEB`          | Render             | Yes      | `true`                    | Serves `apps/web/dist` same-origin.                                        |
| `API_DOCS_ENABLED`          | Render             | Yes      | `false`                   | Keeps `/docs` and `/openapi.json` off in production.                       |
| `APP_PUBLIC_ORIGIN`         | Render (Dashboard) | Yes      | `sync: false`             | Exact `https://<app>.onrender.com` origin (no trailing slash).             |
| `API_PUBLIC_ORIGIN`         | Render (Dashboard) | Yes      | `sync: false`             | Same as `APP_PUBLIC_ORIGIN` in single-origin topology.                     |
| `BETTER_AUTH_SECRET`        | Render (Dashboard) | Yes      | `sync: false`             | Unique >= 32-char secret; must differ from internal endpoint secrets.      |
| `AUTH_TRUST_PROXY`          | Render             | Yes      | `false`                   | Fail-closed until exact proxy CIDRs are verified in `TRUSTED_PROXY_CIDRS`. |
| `AUTH_RATE_LIMIT_ENABLED`   | Render             | Yes      | `true`                    | Protects auth endpoints against brute force.                               |
| `AUTH_HASH_CONCURRENCY_MAX` | Render             | Yes      | `2`                       | Bounds peak `scrypt` RAM usage within 512 MB.                              |
| `AUTH_HASH_QUEUE_MAX`       | Render             | Yes      | `4`                       | Rejects overload cleanly instead of OOMing.                                |

## 2. Database URLs (4-Role Isolation)

| Variable                 | Where Set                       | Required                             | Notes                                                                                                                             |
| ------------------------ | ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_MIGRATION_URL` | **Local operator machine ONLY** | For migrations only                  | `saved_resources_migrator`, direct non-pooled Neon host, `?sslmode=verify-full&channel_binding=require`. **Never set on Render.** |
| `DATABASE_URL`           | Render (Dashboard)              | Yes                                  | `saved_resources_app`, `?sslmode=verify-full` (TLS >= 1.2 enforced). `DATABASE_POOL_MAX=5`.                                       |
| `DATABASE_WORKER_URL`    | Render (Dashboard)              | When dispatch/ops enabled            | `saved_resources_worker`, distinct role from `DATABASE_URL`. `WORKER_DB_POOL_MAX=2`.                                              |
| `DATABASE_OWNER_URL`     | Render (Dashboard)              | Only when `OWNER_ADMIN_ENABLED=true` | `saved_resources_owner`, `SELECT` on 4 `app.users` columns only. `OWNER_DB_POOL_MAX=2`.                                           |

## 3. Private Beta, Owner Admin, Worker Dispatch & Ops Metrics

| Variable                          | Where Set          | Blueprint Value | Notes                                                                                             |
| --------------------------------- | ------------------ | --------------- | ------------------------------------------------------------------------------------------------- |
| `BETA_ALLOWLIST_ENABLED`          | Render             | `true`          | Restricts registration to `BETA_ALLOWED_EMAILS`.                                                  |
| `BETA_ALLOWED_EMAILS`             | Render (Dashboard) | `sync: false`   | Comma-separated lowercase allowlist.                                                              |
| `WORKER_DISPATCH_ENABLED`         | Render             | `true`          | Enables `POST /internal/worker/dispatch` (hidden from OpenAPI).                                   |
| `WORKER_DISPATCH_SECRET`          | Render (Dashboard) | `sync: false`   | Unique >= 32-char Bearer secret; distinct from `BETTER_AUTH_SECRET` and `OPS_METRICS_SECRET`.     |
| `WORKER_DISPATCH_TIMEOUT_MS`      | Render             | `20000`         | Bounded 1–25 s child deadline (`SIGTERM` -> `SIGKILL`).                                           |
| `WORKER_DISPATCH_MIN_INTERVAL_MS` | Render             | `60000`         | Cooldown returning `429 Retry-After` on replay bursts.                                            |
| `WORKER_MAX_OLD_SPACE_MB`         | Render             | `160`           | Passed as `--max-old-space-size=160` to child worker.                                             |
| `WORKER_CONCURRENCY`              | Render             | `1`             | Strictly sequential within 512 MB RAM.                                                            |
| `EXTRACTION_CONCURRENCY`          | Render             | `1`             | Strictly single active HTML parse isolate at a time.                                              |
| `OPS_METRICS_ENABLED`             | Render             | `true`          | Enables `GET /internal/ops/metrics` (hidden from OpenAPI).                                        |
| `OPS_METRICS_SECRET`              | Render (Dashboard) | `sync: false`   | Unique >= 32-char Bearer secret; distinct from `WORKER_DISPATCH_SECRET` and `BETTER_AUTH_SECRET`. |
| `OWNER_ADMIN_ENABLED`             | Render             | `false`         | Enable only after owner registers and `OWNER_USER_ID` is confirmed.                               |
| `OWNER_USER_ID`                   | Render (Dashboard) | `sync: false`   | Exact owner `app.users.id`.                                                                       |
| `OWNER_EXPECTED_EMAIL`            | Render (Dashboard) | `sync: false`   | Exact verified owner email.                                                                       |

## 4. Email (Brevo) & Optional AI (Groq)

| Variable                              | Where Set          | Blueprint Value | Notes                                                            |
| ------------------------------------- | ------------------ | --------------- | ---------------------------------------------------------------- |
| `EMAIL_TRANSPORT`                     | Render             | `brevo`         | Auth emails (verification, password reset).                      |
| `BREVO_API_KEY`                       | Render (Dashboard) | `sync: false`   | Kept strictly in API; **never** passed to spawned worker child.  |
| `EMAIL_FROM_ADDRESS`                  | Render (Dashboard) | `sync: false`   | Verified sender in Brevo.                                        |
| `EMAIL_FROM_NAME`                     | Render             | `SaveDue`       | Display sender name.                                             |
| `REMINDER_EMAIL_TRANSPORT`            | Render             | `brevo`         | Reminder delivery in worker child.                               |
| `REMINDER_BREVO_API_KEY`              | Render (Dashboard) | `sync: false`   | Can be a separate scoped Brevo API key.                          |
| `REMINDER_EMAIL_FROM_ADDRESS`         | Render (Dashboard) | `sync: false`   | Verified sender in Brevo.                                        |
| `REMINDER_EMAIL_GLOBAL_DAILY_LIMIT`   | Render             | `100`           | Reserves `>= 200/day` for auth emails on Brevo Free (`300/day`). |
| `REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT`  | Render             | `25`            | Prevents burst exhaustion.                                       |
| `REMINDER_EMAIL_PER_USER_DAILY_LIMIT` | Render             | `10`            | Per-account abuse bound.                                         |
| `AI_PROVIDER`                         | Render             | `disabled`      | Set to `groq` only after ZDR is enabled in Groq Console.         |
| `AI_MODEL` / `AI_API_KEY`             | Render (Dashboard) | `sync: false`   | Optional; passed to worker child only when configured.           |

## 5. Secrets Isolation Guarantee in Worker Spawn

`buildSanitizedWorkerDispatchEnv()` in `apps/api/src/worker-dispatch.ts` explicitly strips `DATABASE_URL`, `DATABASE_OWNER_URL`, `BETTER_AUTH_SECRET`, `BREVO_API_KEY`, `BETA_ALLOWED_EMAILS`, `WORKER_DISPATCH_SECRET`, and `OPS_METRICS_SECRET` before spawning `apps/worker/dist/index.js`.
