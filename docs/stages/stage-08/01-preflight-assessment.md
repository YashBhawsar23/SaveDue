# 01 — Preflight Assessment

## 1. Repository Baseline

- **Project:** SaveDue (`saved-resources`), `F:\saved-resources`
- **Remote:** `https://github.com/YashBhawsar23/SaveDue.git`
- **Branch:** `feature-testing` at approved Stage 07 main merge `9000965` (PR #7 merge of `3e7cdbe`).
- **Pre-existing uncommitted working-tree state (honestly disclosed & preserved):** The working tree already contained uncommitted private-beta deployment preparation edits from the immediately preceding task (`render.yaml`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`, `apps/api/src/static-web.ts`, `apps/api/src/private-beta.test.ts`, `apps/api/src/beta-access.integration.test.ts`, `docs/deployment/private-beta/`, and targeted edits to `.env.example`, `apps/api/src/{app,config,email,index}.ts`, `apps/web/vite.config.ts`, `package.json`, `packages/database/src/{config,index,pool}.ts`, `scripts/review-archive.mjs`). Every existing file was preserved intact without resetting, overwriting, or expanding deployment remediation scope.
- **Migrations `0001`–`0006`:** Unmodified byte-for-byte.

## 2. Architecture Inspected

- `apps/worker/`: Stage 01 smoke-only runner (`config.ts`, `index.ts`, `logger.ts`, `worker.ts`, `worker.test.ts`).
- `packages/database/`: `pg@8.23.1`, `node-pg-migrate@9.0.1`, `withTransaction` / `withUserTransaction`, `verifyConnectedDatabaseIdentity`, `checkDatabaseReadiness`, `0001`–`0006` SQL migrations (`0005` already defines `uq_resource_owner` `UNIQUE (user_id, id)` on `app.resources`).
- `packages/shared/`: Zod schemas, logging/env helpers, zero Node/PG leakage into browser bundle.
- `scripts/`: `db-bootstrap-roles.mjs` (isolated local cluster port `55432` + CI opt-in), `db-migrate.mjs`, `pg-local.mjs`, `dev.mjs`, `review-archive.mjs`.
- `.github/workflows/ci.yml`: `ubuntu-latest` + disposable `postgres:18` service.
- `tests/support/verified-test-db.ts`: fail-closed identity verification and teardown guard.

## 3. Runtime & Zero-Cost Compliance

- Node.js `v26.15.1`, npm `11.21.3`, local isolated PostgreSQL `18.6` (`127.0.0.1:55432`).
- Zero new third-party runtime dependencies introduced (`apps/worker` links existing workspace `@saved-resources/database`).
- Fully compliant with `NFR-COST-001` (₹0 / \$0/month): no Redis, BullMQ, RabbitMQ, Kafka, or paid schedulers.
