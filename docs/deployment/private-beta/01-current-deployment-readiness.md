> **SUPERSEDED BY STAGE 19 / 19-R:** Retained as historical Stage 07 context only. Use [`docs/stages/stage-19/`](../../stages/stage-19/) for current deployment readiness, SQL scripts, scheduler, backup/recovery runbook, and Gate C checklist.

# 01 — Current Deployment Readiness

- **Assessment Date:** 2026-12-24
- **Approved Baseline:** `origin/main` `9000965` (PR #7 merge of Stage 07 commit `3e7cdbe`)
- **Working Branch:** `feature-testing` at `3e7cdbe` (clean)
- **Scope:** Read-only assessment for a **restricted private beta** (Stages 01–07) under mandatory `NFR-COST-001` (₹0 / \$0 per month). No application code, migrations, dependencies, or infrastructure were modified.

## Readiness Classification

**`READY AFTER SPECIFIED REMEDIATION`**

SaveDue's core architecture, authentication, RLS isolation, search, and verification gates are production-oriented and healthy (`202/202` unit tests, `57/57` PG integration tests, `4/4` E2E tests, `0` npm audit vulnerabilities, `129.40 kB` gzip frontend JS). However, it **cannot** start or operate safely in production today because of four explicit deployment blockers:

| ID        | Gap                                                              | Severity | Blocking Private Beta? | Summary                                                                               |
| --------- | ---------------------------------------------------------------- | -------- | ---------------------- | ------------------------------------------------------------------------------------- |
| DEPLOY-01 | No production email adapter (`local-outbox`/`memory` only)       | Critical | **Yes**                | `apps/api/src/config.ts` & `email.ts` fail closed on `NODE_ENV=production`            |
| DEPLOY-02 | Open user registration (`POST /api/auth/sign-up/email`)          | Critical | **Yes**                | No invite/allowlist gate to restrict beta testers or protect free-tier quotas         |
| DEPLOY-03 | Managed PG role bootstrap mismatch                               | High     | **Yes**                | `db-bootstrap-roles.mjs` is loopback/superuser-only; migrations reference fixed roles |
| DEPLOY-04 | No single-origin static SPA serving in Fastify                   | High     | **Yes**                | `apps/api/src/app.ts` serves JSON API only; no `apps/web/dist` fallback handler       |
| DEPLOY-05 | `AUTH_TRUST_PROXY` / `TRUSTED_PROXY_CIDRS` unconfigured for host | Medium   | Conditional            | Required for accurate per-IP rate limiting behind Render's reverse proxy              |
| DEPLOY-06 | Node.js `>=26.15.1 <27` runtime availability check               | Medium   | Conditional            | Confirm hosting provider supports Node.js 26.x cleanly before deploy                  |
| DEPLOY-07 | No automated off-provider encrypted backup drill                 | Medium   | Recommended            | Neon Free provides only 6 h PITR; manual `pg_dump` drill required before real data    |
| DEPLOY-08 | Hosting proxy access logs may capture `?q=`                      | Low      | Documented             | Fastify logs strip query strings, but edge/proxy logs may record full request URLs    |
| DEPLOY-09 | Missing `Referrer-Policy`, `HSTS`, and CSP response headers      | Low      | Recommended            | `app.ts` currently sets `x-content-type-options: nosniff` and `x-frame-options: DENY` |

## What Already Works Well

- Strict production startup validation in `apps/api/src/config.ts` (refuses placeholder secrets, disables rate-limit bypass, requires HTTPS origins, disables dev email transports, defaults `API_DOCS_ENABLED=false`).
- Single modular backend (`apps/api`) with bounded `pg.Pool` (`max: 10`), `statement_timeout`, and graceful `SIGTERM`/`SIGINT` shutdown (`apps/api/src/index.ts`).
- `apps/api/src/index.ts` does **not** auto-load `.env` files in production.
- Portable standard PostgreSQL 18 schema (`0001`–`0006`) using `pg` and `node-pg-migrate` with `ENABLE` + `FORCE ROW LEVEL SECURITY`.
- Native PostgreSQL `'simple'` full-text search requiring zero external search engines or Redis.
