# Environment Configuration & Secret Management

## 1. Stage 01 Variables

All variables are documented in [`.env.example`](../../.env.example). Every Stage 01 variable has a safe local default so the foundation runs without requiring a `.env` file or external credentials.

| Variable                                   | Scope               | Required | Default                           | Purpose                                                                                                              |
| ------------------------------------------ | ------------------- | -------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                 | API, Worker         | No       | `development`                     | Runtime mode: `development`, `test`, or `production`. Controls error detail sanitisation.                            |
| `LOG_LEVEL`                                | API, Worker         | No       | `info`                            | Structured log verbosity (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`).                             |
| `API_HOST`                                 | API (private)       | No       | `127.0.0.1`                       | Network interface to bind. Defaults to loopback for safe local dev.                                                  |
| `API_PORT`                                 | API (private)       | No       | `3001`                            | TCP port (`1`–`65535`).                                                                                              |
| `WORKER_MODE`                              | Worker (private)    | No       | `smoke`                           | Stage 01 supports `smoke` only (bounded lifecycle check; no job queue).                                              |
| `API_DOCS_ENABLED`                         | API (private)       | No       | `true` (dev/test), `false` (prod) | Controls `/openapi.json` and `/docs` Swagger UI availability.                                                        |
| `DATABASE_URL`                             | API (private)       | Prod     | Unset (dev)                       | Least-privilege runtime role URL (`saved_resources_app`).                                                            |
| `DATABASE_MIGRATION_URL`                   | Scripts (private)   | Migrate  | Unset                             | Least-privilege migration role URL (`saved_resources_migrator`).                                                     |
| `DATABASE_TEST_URL`                        | Tests (private)     | Int test | Unset                             | Isolated `*_test` database URL (never falls back to `DATABASE_URL`).                                                 |
| `DATABASE_TEST_MIGRATION_URL`              | Tests (private)     | Int test | Unset                             | Optional migration URL targeting the isolated `*_test` database.                                                     |
| `ADMIN_DATABASE_URL`                       | Bootstrap (private) | Setup    | Unset                             | Used **only** by `npm run db:bootstrap-roles`.                                                                       |
| `MIGRATOR_DB_PASSWORD` / `APP_DB_PASSWORD` | Bootstrap (private) | Setup    | Unset                             | Distinct random role passwords for bootstrap.                                                                        |
| `DATABASE_POOL_MAX`                        | API/DB (private)    | No       | `10`                              | Pool max connections (`1`–`50`).                                                                                     |
| `DATABASE_CONNECT_TIMEOUT_MS`              | API/DB (private)    | No       | `5000`                            | Connection acquisition timeout (`500`–`30000`).                                                                      |
| `DATABASE_QUERY_TIMEOUT_MS`                | API/DB (private)    | No       | `5000`                            | Query/statement timeout (`500`–`60000`).                                                                             |
| `DATABASE_IDLE_TIMEOUT_MS`                 | API/DB (private)    | No       | `30000`                           | Idle client eviction (`1000`–`300000`).                                                                              |
| `DATABASE_READINESS_TIMEOUT_MS`            | API/DB (private)    | No       | `2000`                            | Bounded `/ready` check timeout (`250`–`10000`).                                                                      |
| `RESOURCE_QUOTA_PER_USER`                  | API (private)       | No       | `1000`                            | Maximum total saved resources (active + archived) per account (Stage 04).                                            |
| `RESOURCE_RATE_LIMIT_WINDOW_SECONDS`       | API (private)       | No       | `60`                              | Sliding/fixed window in seconds for `/api/resources` read/write limits (Stage 04).                                   |
| `RESOURCE_RATE_LIMIT_READ_MAX`             | API (private)       | No       | `120`                             | Max resource read requests per user per window (Stage 04).                                                           |
| `RESOURCE_RATE_LIMIT_WRITE_MAX`            | API (private)       | No       | `60`                              | Max resource write requests per user per window (Stage 04).                                                          |
| `VITE_API_BASE_URL`                        | Web (public)        | No       | `""`                              | Optional origin prefix for API calls when not using the Vite dev proxy. **Never put secrets in `VITE_*` variables.** |

## 2. Scoped Environment Files & Precedence (Updated Stage 02-R)

Credentials are isolated into separate gitignored files loaded via Node's native `util.parseEnv` (`@saved-resources/shared/env`):

| File           | Tracked Template       | Loaded By                                                            | Contents                                                                                                            |
| -------------- | ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `.env`         | `.env.example`         | `apps/api` (dev only), `apps/worker` (dev only), `scripts/dev.mjs`   | Runtime settings & `DATABASE_URL` (`saved_resources_app`) ONLY. Never auto-loaded in `NODE_ENV=production`.         |
| `.env.admin`   | `.env.admin.example`   | `scripts/db-bootstrap-roles.mjs` ONLY                                | `LOCAL_PG_PORT`, `ADMIN_DATABASE_URL`, and 4 distinct role bootstrap passwords.                                     |
| `.env.migrate` | `.env.migrate.example` | `npm run db:migrate`, `db:status`, `db:rollback` ONLY                | `DATABASE_MIGRATION_URL` (`saved_resources_migrator`).                                                              |
| `.env.test`    | `.env.test.example`    | `npm run test:integration`, `db:migrate:test`, `db:status:test` ONLY | `DATABASE_TEST_URL` (`saved_resources_test_app`) & `DATABASE_TEST_MIGRATION_URL` (`saved_resources_test_migrator`). |

Precedence:

1. **Explicit process environment variables** (`process.env`) — highest precedence; never overwritten.
2. **Scoped env file** (when present; missing optional files are ignored cleanly).
3. **Safe Zod defaults** — lowest precedence.

- `apps/api/src/config.ts` and `apps/worker/src/config.ts` validate `process.env` once at startup using Zod.
- `apps/web/vite.config.ts` derives the `/api` dev proxy target dynamically from the effective `API_HOST`/`API_PORT` (mapping wildcard bind hosts `0.0.0.0` / `::` to `127.0.0.1`) and fails fast on invalid ports. Non-`VITE_` variables are never exposed to browser builds.
- `apps/web/src/config.ts` validates the public `VITE_API_BASE_URL` value using safe URL parsing (allowing empty string for same-origin proxy or `http:`/`https:` URLs only).
- Invalid configuration throws an actionable error listing only the variable name and validation reason (formatted via `formatZodIssues` in `@saved-resources/shared`), **never echoing the raw environment value**.
- Environment variables are never scattered across arbitrary source modules via unvalidated `process.env` reads.

## 3. Secret Boundaries & Git Hygiene

- Actual `.env` and `.env.*` files are excluded by `.gitignore` (only `.env.example` is tracked).
- Private keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`) and `.local/` runtime state are ignored by Git.
- Frontend builds only ever receive variables prefixed with `VITE_`. Backend and worker variables are never imported or bundled into `apps/web`.
- Stage 01 deliberately does **not** require `DATABASE_URL`, `BETTER_AUTH_SECRET`, AI API keys, or email API keys. Those will be introduced in their respective stages (02, 03, 10, 12).

## 4. Future Production Secret Management & Rotation (Stage 19)

Before public deployment:

- Inject production secrets exclusively through the hosting platform's secret manager (never committed or baked into container images).
- Use separate credentials per environment (dev, staging, production) and per service role (migrator, API, worker).
- Establish documented rotation procedures for auth signing secrets, DB passwords, AI API keys, and email provider keys.
- Ensure startup checks fail fast in `production` if required secrets are missing, weak, or using local-development defaults.

## Stage 05 organisation

CATEGORY_QUOTA_PER_USER defaults to 100 (1–1000), TAG_QUOTA_PER_USER to 500 (1–5000), BULK_WRITE_MAX to 10 per minute (1–60). Use identical settings across API instances. Shared fixed caps are 20 tags and 50 bulk items. No new secrets.

## Stage 08 worker configuration (`.env.worker`)

Worker database credentials live exclusively in `.env.worker` (`DATABASE_WORKER_URL`; tests use `DATABASE_TEST_WORKER_URL` in `.env.test`; role bootstrap uses `WORKER_DB_PASSWORD` / `TEST_WORKER_DB_PASSWORD` in `.env.admin`). Never fall back to `DATABASE_URL`, `DATABASE_MIGRATION_URL`, or `ADMIN_DATABASE_URL`. See `.env.worker.example` and [queue-operations.md](queue-operations.md).
