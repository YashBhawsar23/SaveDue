# Environment Configuration & Secret Management

## 1. Stage 01 Variables

All variables are documented in [`.env.example`](../../.env.example). Every Stage 01 variable has a safe local default so the foundation runs without requiring a `.env` file or external credentials.

| Variable            | Scope            | Required | Default       | Purpose                                                                                                              |
| ------------------- | ---------------- | -------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`          | API, Worker      | No       | `development` | Runtime mode: `development`, `test`, or `production`. Controls error detail sanitisation.                            |
| `LOG_LEVEL`         | API, Worker      | No       | `info`        | Structured log verbosity (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`).                             |
| `API_HOST`          | API (private)    | No       | `127.0.0.1`   | Network interface to bind. Defaults to loopback for safe local dev.                                                  |
| `API_PORT`          | API (private)    | No       | `3001`        | TCP port (`1`–`65535`).                                                                                              |
| `WORKER_MODE`       | Worker (private) | No       | `smoke`       | Stage 01 supports `smoke` only (bounded lifecycle check; no job queue).                                              |
| `VITE_API_BASE_URL` | Web (public)     | No       | `""`          | Optional origin prefix for API calls when not using the Vite dev proxy. **Never put secrets in `VITE_*` variables.** |

## 2. Loading Precedence & Validation Behaviour

1. **Explicit process environment variables** (`process.env`) — highest precedence; never overwritten by `.env`.
2. **Optional root `.env` file** — loaded automatically by `apps/api`, `apps/worker`, and `scripts/dev.mjs` via Node's native `process.loadEnvFile` (`@saved-resources/shared/env`), and by `apps/web/vite.config.ts` via Vite's `loadEnv(..., repoRoot, "")` with `envDir: repoRoot`. Missing `.env` files are ignored cleanly.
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
