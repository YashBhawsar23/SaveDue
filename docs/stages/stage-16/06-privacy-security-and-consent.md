# Stage 16 — Privacy, Security and Consent

## 1. Zero External Data Transmission

- Stage 16 introduces **zero** external API calls, **zero** embedding providers, and **zero** network requests from related-resource discovery or retrieval evaluation.
- Private personal notes (`app.personal_notes`) are strictly excluded from:
  - Related-resource keyword token extraction (`extractSourceKeywordTokens`).
  - Related-resource SQL scoring.
  - Related-resource API response payloads.
- Existing Stage 10 AI enrichment remains opt-in (`ai_enrichment_enabled = false` by default) and strictly isolated from Stage 16.

## 2. Database, API & Test-Safety Isolation Controls

- `listRelatedResources` executes **two SELECT statements** inside `withUserTransaction(pool, userId, ..., { isolationLevel: "REPEATABLE READ", readOnly: true })` (sets `app.current_user_id` for PostgreSQL `FORCE ROW LEVEL SECURITY` with a single consistent MVCC snapshot).
- Every CTE and join includes explicit `user_id = $1` predicates; account-private metadata (`user_title`, `user_description`, `extracted_title`) is processed strictly locally and never transmitted externally.
- Personal notes (`app.personal_notes`) are strictly excluded from keyword extraction, scoring, and response payloads.
- Cross-account requests to `GET /api/resources/:resourceId/related` return HTTP `404` (never leaking whether a foreign resource exists). Direct repository calls with another user's `userId` return `null`.
- Response sets `cache-control: no-store` and verifies expected-session-context headers (`409 SESSION_CONTEXT_MISMATCH` on mismatch).
- Client validates every response with pure Zod-free `isRelatedResourcesResponse()`, forwards `AbortSignal`, binds requests to the captured session generation, discards delayed cross-session responses, and handles `401` auth expiry.
- All keyword inputs are converted to parameterized `to_tsquery('simple', $5::text)` lexemes drawn only from `[\p{L}\p{N}]{3,}` tokens (SQL-injection immune).
- Unauthenticated requests return HTTP `401`; out-of-range `limit` returns HTTP `400`; rate limits reuse `res:read`.
- Integration suite (`apps/api/src/intelligence.integration.test.ts`), evaluation harness (`scripts/eval-retrieval.mjs`), and E2E suite (`tests/e2e/stage16.spec.ts`) all use fail-closed `createVerifiedTestDbGuard()`, verify both runtime and migration pools (`requireRestricted: true`), scope cleanup strictly to created synthetic users, and contain zero broad `DELETE` statements.
- Verified on real PostgreSQL 18.6 (`0` leaked foreign rows and `0` IPv6 prefix false positives across 100- and 1,000-resource scenarios).
