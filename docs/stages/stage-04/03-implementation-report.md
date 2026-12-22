# Stage 04 — Implementation Report

- **Date:** 2026-12-22
- **Branch / Baseline:** `feature-testing` (HEAD `907c302`, Stage 03 merge in `origin/main` at `2804644`)
- **Zero-Cost Constraint (`NFR-COST-001`):** ₹0 (\$0)/month maintained — zero new dependencies added, zero Redis, zero object storage, zero external APIs or AI services.

## 1. Summary of Implemented Functionality

Implemented save-first, owner-scoped core link and resource management across shared contracts, PostgreSQL schema/repository, and Fastify REST API with OpenAPI generation:

- **URL validation & conservative normalisation** ([`packages/shared/src/resource-url.ts`](../../../packages/shared/src/resource-url.ts)): browser-safe, Zod-free, zero network calls; trims whitespace, enforces 2,048 UTF-8 byte cap before and after normalisation, requires `http://` or `https://`, rejects relative/protocol-relative URLs, embedded credentials, backslashes, control chars, embedded whitespace, empty ports, and ambiguous numeric IPv4 host forms (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`). Preserves HTTP vs HTTPS, `www.`, non-default ports, case-sensitive paths, trailing slashes on non-root paths, query order/values/repeats, encoded reserved chars, and non-empty fragments.
- **Strict API contracts** ([`packages/shared/src/resources.ts`](../../../packages/shared/src/resources.ts)): `.strict()` Zod schemas for create, PATCH, list query, params, and safe responses. Rejects unknown/system/AI/deferred fields (`userId`, `id`, `version`, `processingStatus`, `aiTitle`, `notes`, `reminders`, `tags`, `categories`).
- **Database migration `0004_core_resources.sql`** ([`packages/database/migrations/0004_core_resources.sql`](../../../packages/database/migrations/0004_core_resources.sql)): strictly additive (`0001`–`0003` untouched). Creates `app.resources` with `uuid` PK, `user_id` FK (`ON DELETE CASCADE`), millisecond `timestamptz(3)`, `version >= 1`, `status`/`archived_at` consistency check, `processing_status = 'manual'`, `uq_resources_user_normalised_url`, `ix_resources_user_created_id`, `ENABLE`/`FORCE ROW LEVEL SECURITY` with default-deny policies, explicit runtime DML grants only, and advances `app.foundation_metadata.stage_version` to `'stage-04'`.
- **PostgreSQL repository** ([`packages/database/src/resources-repo.ts`](../../../packages/database/src/resources-repo.ts)): `createResource` (acquires `app.users FOR UPDATE` compatible with Stage 03 account deletion, enforces quota across active + archived atomically, `ON CONFLICT DO NOTHING`), `getResourceById`, `listResources` (bounded keyset pagination, default 25, max 100, lossless millisecond cursor codec), `updateResource` (`FOR UPDATE`, `expectedVersion` optimistic concurrency, true no-op skips version increment, `SAVEPOINT` handling `23505` on `uq_resources_user_normalised_url`), and `deleteResource`. Every call runs inside `withUserTransaction()`.
- **REST API routes** ([`apps/api/src/resources-routes.ts`](../../../apps/api/src/resources-routes.ts)): `POST /api/resources`, `GET /api/resources`, `GET /api/resources/:resourceId`, `PATCH /api/resources/:resourceId`, `DELETE /api/resources/:resourceId` (idempotent non-disclosing `204`). Registered cleanly from `apps/api/src/app.ts` with OpenAPI `Resources` tag, `cache-control: no-store`, CSRF Origin/Referer checks, verified-email session guard, configurable per-user quota (`RESOURCE_QUOTA_PER_USER=1000`), and durable PG read/write rate limits (`120/60s` read, `60/60s` write).
- **Privacy-safe logging** ([`packages/shared/src/logging.ts`](../../../packages/shared/src/logging.ts)): added static allowlist `/api/resources` and dynamic template `/api/resources/:resourceId`. Zero raw URLs, query strings, fragments, titles, or descriptions logged.
- **Readiness marker:** Updated default `requiredStageVersion` in `packages/database/src/health.ts` to `'stage-04'`.

## 2. Files Created & Modified

- **Created:** `packages/shared/src/resource-url.ts`, `packages/shared/src/resources.ts`, `packages/shared/src/resource-url.test.ts`, `packages/database/migrations/0004_core_resources.sql`, `packages/database/src/resources-repo.ts`, `apps/api/src/resources-routes.ts`, `apps/api/src/resources-unit.test.ts`, `apps/api/src/resources.integration.test.ts`, `docs/decisions/0015-resource-persistence-and-url-normalisation.md`, `docs/stages/stage-04/01`–`08`.
- **Modified:** `packages/shared/src/index.ts`, `packages/shared/src/logging.ts`, `packages/shared/package.json`, `packages/database/src/index.ts`, `packages/database/src/health.ts`, `packages/database/src/database.test.ts`, `packages/database/src/database.integration.test.ts`, `apps/api/src/config.ts`, `apps/api/src/app.ts`, `apps/api/src/api.test.ts`, `.env.example`.

## 3. Dependencies

- **Introduced:** None (`0` added dependencies; `npm audit` `0` vulnerabilities).
- **Frontend bundle impact:** `apps/web/dist/assets/*.js` unchanged at `276.55 kB` (`79.18 kB` gzip), `WEB_BUNDLE_SECRET_HITS=0`.
