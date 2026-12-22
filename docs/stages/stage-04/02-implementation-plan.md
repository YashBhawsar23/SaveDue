# Stage 04 — Implementation Plan

- **Date:** 2026-12-22
- **Scope:** Core save-first link & resource management API, PostgreSQL schema with `FORCE ROW LEVEL SECURITY`, conservative URL validation & normalisation, optimistic concurrency, keyset pagination, quotas, rate limits, privacy-safe logging, OpenAPI schemas, and comprehensive verification.
- **Zero-cost requirement:** ₹0 (\$0)/month; zero new npm dependencies, zero Redis, zero external fetching/APIs, zero AI services.

## 1. Database Schema (`0004_core_resources.sql`)

- Table `app.resources` (strictly additive; `0001`–`0003` untouched):
  - `id uuid PRIMARY KEY`
  - `user_id text NOT NULL REFERENCES app.users(id) ON DELETE CASCADE`
  - `original_url text NOT NULL` (`octet_length` 1–2048, `http(s)://`)
  - `normalised_url text NOT NULL` (`octet_length` 1–2048, `http(s)://`)
  - `user_title text` (nullable, `char_length` 1–300)
  - `user_description text` (nullable, `char_length` 1–5000)
  - `is_favourite boolean NOT NULL DEFAULT false`
  - `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))`
  - `processing_status text NOT NULL DEFAULT 'manual' CHECK (processing_status IN ('manual'))`
  - `archived_at timestamptz(3)` (consistent with `status`)
  - `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`
  - `created_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now())`
  - `updated_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', now())`
- Indexes:
  - `uq_resources_user_normalised_url (user_id, normalised_url)` — owner-scoped uniqueness & duplicate detection (max index tuple ~2,176 B < 2,704 B btree limit).
  - `ix_resources_user_created_id (user_id, created_at DESC, id DESC)` — deterministic newest-first keyset pagination & efficient `ON DELETE CASCADE` lookup.
- RLS: `ENABLE` + `FORCE ROW LEVEL SECURITY` with default-deny `SELECT`, `INSERT`, `UPDATE` (`USING` + `WITH CHECK`), and `DELETE` policies on `NULLIF(current_setting('app.current_user_id', true), '')`.
- Least-privilege grants: `REVOKE ALL FROM PUBLIC`; `GRANT SELECT, INSERT, UPDATE, DELETE` to runtime roles only.
- Readiness marker advanced to `'stage-04'`.

## 2. Shared Modules (`packages/shared`)

- `src/resource-url.ts`: browser-safe, Zod-free `validateAndNormalizeResourceUrl` (WHATWG URL, HTTP/HTTPS only, rejects embedded credentials/control chars/backslashes/relative/oversized >2,048 UTF-8 bytes, conservative normalisation preserving scheme, non-default port, `www.`, case-sensitive path, trailing slash on non-root, query order/values/repeats, and non-empty fragments) + text sanitiser.
- `src/resources.ts`: strict Zod request/query/response schemas (`.strict()` rejecting mass-assignment & system/AI fields).
- `src/logging.ts`: add `/api/resources` and `/api/resources/:resourceId` templates.

## 3. Repository & API (`packages/database`, `apps/api`)

- `packages/database/src/resources-repo.ts`: `createResource`, `getResourceById`, `listResources` (keyset cursor, default 25, max 100), `updateResource` (optimistic concurrency `expectedVersion`, no-op detection, duplicate detection), `deleteResource`, strict cursor codec. Every call uses `withUserTransaction()` + explicit `WHERE user_id = $1`.
- `apps/api/src/config.ts`: `RESOURCE_QUOTA_PER_USER=1000`, `RESOURCE_RATE_LIMIT_WINDOW_SECONDS=60`, `RESOURCE_RATE_LIMIT_READ_MAX=120`, `RESOURCE_RATE_LIMIT_WRITE_MAX=60`.
- `apps/api/src/resources-routes.ts`: Fastify + Zod/OpenAPI routes (`POST /api/resources`, `GET /api/resources`, `GET /api/resources/:resourceId`, `PATCH /api/resources/:resourceId`, `DELETE /api/resources/:resourceId`) reusing `requireVerifiedAuth`, `enforceOriginCheck`, `enforceRateLimit`, and `applyAuthSecurityHeaders`.

## 4. Concurrency Strategy

- Resource creation locks `app.users WHERE id = $1 FOR UPDATE` inside `withUserTransaction` before quota check and `INSERT ... ON CONFLICT (user_id, normalised_url) DO NOTHING`, preventing both concurrent duplicate rows, concurrent quota bypass, and resurrection during account deletion.
- Resource updates lock `app.resources WHERE id = $1 AND user_id = $2 FOR UPDATE`, validate `expectedVersion`, skip version increment on true no-op, and map only `23505` on `uq_resources_user_normalised_url` to `RESOURCE_DUPLICATE`.

## 5. Verification Plan

- Unit tests: URL matrix (20+ edge cases, idempotence, byte limits), strict schemas, cursor codec, network-free save check, log sanitization.
- Live PostgreSQL `18.6` integration tests: migration `0004`, full CRUD lifecycle, duplicates across users/archived, max-length 2,048-byte URL index test, pagination with identical timestamps, quotas + recovery, direct runtime-role RLS + same-PID pool reuse, 10+ concurrent duplicate saves, concurrent URL edits, quota boundary race, update-vs-delete race, create-vs-account-delete race, rollback, auth/CSRF/origin/rate-limit matrix, and synthetic 10,000-resource `EXPLAIN (ANALYZE, BUFFERS)` benchmark.
- Regression checks: `npm run check`, `npm run test:coverage`, `npm audit`, `db:status`/`db:status:test`, `test:integration`, `test:e2e`, `dev:worker`, OpenAPI `/openapi.json`, web bundle boundary check.

## 6. Out of Scope (Deferred)

Categories, tags, private notes (Stage 05), resource UI dashboard & design system (Stage 06), full-text/semantic search & filters (Stage 07), durable jobs (Stage 08), URL fetching & SSRF extraction (Stage 09), AI enrichment (Stage 10), reminders & reviewed/completed states (Stage 11), notifications/email (Stage 12), import/export (Stage 14), browser extension (Stage 15).
