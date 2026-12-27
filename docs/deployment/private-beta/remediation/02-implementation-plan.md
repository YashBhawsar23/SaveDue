# 02 — Implementation Plan

## 1. Guiding Principles

- Preserve all Stage 01–07 architecture, RLS policies, authentication security controls, accepted `S3-39` exception, migrations `0001`–`0006`, and existing test suites.
- Add **zero** new runtime dependencies: use native Node.js `fetch` for Brevo HTTPS email delivery and a zero-dependency Fastify static handler for `apps/web/dist`.
- Keep all changes strictly minimal, fail-closed in production, and verifiable locally without cloud credentials.

## 2. Work Breakdown (`DEPLOY-01` – `DEPLOY-10`)

| ID        | Target Area                                                                                | Implementation Summary                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| DEPLOY-01 | `apps/api/src/email.ts`, `config.ts`                                                       | `BrevoEmailAdapter` (HTTPS API, plain text only, bounded timeout, no retries, sanitised errors).                                             |
| DEPLOY-02 | `apps/api/src/config.ts`, `app.ts`                                                         | Server-side `BETA_ALLOWLIST_ENABLED` / `BETA_ALLOWED_EMAILS` with enumeration-safe responses & revoke.                                       |
| DEPLOY-03 | `packages/database/src/config.ts`, `pool.ts`, `scripts/db-migrate-prod.mjs`, SQL templates | Strict `sslmode=verify-full` TLS enforcement, no-`.env` prod migrator (`--confirm-production`), non-`neon_superuser` SQL templates.          |
| DEPLOY-04 | `apps/api/src/static-web.ts`, `apps/web/vite.config.ts`                                    | Zero-dependency compiled `apps/web/dist` serving, traversal/symlink/asset guards, `sourcemap: false`, `envDir: false` on build.              |
| DEPLOY-05 | `apps/api/src/config.ts`, `app.ts`                                                         | Retain `AUTH_TRUST_PROXY=false` (Render has no published static CIDRs); verify spoofed `X-Forwarded-For` cannot bypass rate limits.          |
| DEPLOY-06 | `apps/api/src/config.ts`, `index.ts`, `package.json`, `.env.example`, `render.yaml`        | `PORT` vs `API_PORT` conflict guard, prod defaults (`0.0.0.0`, static web on, docs off), `start` & `db:migrate:prod` scripts, `render.yaml`. |
| DEPLOY-07 | `scripts/measure-prod-memory.mjs`                                                          | Measure standalone compiled API + SPA RSS, headroom vs 512 MB, latency, errors, and shutdown behaviour.                                      |
| DEPLOY-08 | Scratch `run-beta-local-drills.mjs`                                                        | Rehearse restricted role provisioning, migrations `0001`–`0006`, `pg_dump -Fc`, and `pg_restore` isolation.                                  |
| DEPLOY-09 | `apps/api/src/app.ts`, `static-web.ts`                                                     | Production security headers (`CSP`, `HSTS`, `X-Frame-Options`, `nosniff`, `no-referrer`, `Permissions-Policy`) + `no-store` on API 404.      |
| DEPLOY-10 | `docs/deployment/private-beta/remediation/*`, `scripts/review-archive.mjs`                 | 13 remediation docs, owner setup guide, runbook, traceability, and verified `private-beta` review archive.                                   |
