# Stage 10 — Implementation Report

## 1. Summary

Stage 10 introduces optional, asynchronous, provider-independent AI enrichment on top of the approved Stage 08 durable job queue and Stage 09 webpage extraction pipeline. AI remains **disabled by default** at both the server (`AI_PROVIDER=disabled`, `AI_ENRICHMENT_ENABLED=false`) and user (`ai_enrichment_enabled=false`) levels.

## 2. File Inventory

### New Stage 10 Files

- `packages/shared/src/enrichment.ts` — constants, `AI_LIMITS`, `buildAllowlistedAiInput()`, `hasPotentialSensitiveContent()`, `describeAiErrorCode()`, `normalizeOrganisationCandidate()`, `isDeadlineDateExpired()`.
- `packages/shared/src/enrichment-schemas.ts` — strict Zod schemas for AI output, job payloads, API requests/responses, and suggestion review discriminated union.
- `packages/database/migrations/0011_ai_enrichment.sql` — additive reversible migration (`stage-09` ↔ `stage-10`).
- `packages/database/src/enrichments-repo.ts` — consent preferences, capacity-bounded enqueue, local category/tag matching, suggestion review CAS, worker fenced lifecycle, atomic budget reservation, ledger cleanup.
- `apps/worker/src/ai/types.ts` — `AiEnrichmentAdapter` contract.
- `apps/worker/src/ai/config.ts` — worker-only AI configuration validation (blocks `test-deterministic` in production).
- `apps/worker/src/ai/prompt.ts` — system/data separation and strict OpenAI-compatible JSON schema.
- `apps/worker/src/ai/validate.ts` — strict byte-cap + Zod + date/expiry validation & normalization.
- `apps/worker/src/ai/registry.ts` — adapter factory.
- `apps/worker/src/ai/handler.ts` — production `resource.enrich` job handler.
- `apps/worker/src/ai/adapters/disabled.ts` — production default no-op adapter.
- `apps/worker/src/ai/adapters/test-deterministic.ts` — synthetic test/dev adapter (`isSynthetic: true`).
- `apps/worker/src/ai/adapters/groq.ts` — native `fetch()` Groq Cloud adapter (`openai/gpt-oss-20b`, zero SDK deps).
- `apps/worker/src/ai/ai.test.ts` — 6 unit test cases covering allowlisting, sensitive screening, prompt framing, validation, config enforcement, and Groq adapter error/timeout/size handling.
- `apps/api/src/enrichment-routes.ts` — 5 owner-facing authenticated API routes (`Cache-Control: no-store`, zero AI keys).
- `apps/api/src/enrichment.integration.test.ts` — 3 comprehensive live PostgreSQL integration tests.
- `apps/web/src/lib/enrichment-api.ts` — frontend API client.
- `apps/web/src/components/account/AiPreferencesCard.tsx` — account opt-in AI preferences card.
- `apps/web/src/components/resources/EnrichmentPanel.tsx` — distinct dashed AI panel with synthetic badge, local matches, snapshot-bound confirmation dialog, and deadline candidate review.
- `apps/web/src/stage10.test.tsx` — 2 component test cases.
- `tests/e2e/stage10.spec.ts` — end-to-end Playwright + axe-core desktop/mobile flow.
- `docs/stages/stage-10/01..12-*.md` — Stage 10 documentation suite.

### Modified Stage 10 Files

- `packages/shared/package.json`, `packages/shared/src/index.ts` — export `./enrichment` and Stage 10 types/schemas.
- `packages/database/src/extractions-repo.ts` — cancel queued `resource.enrich` jobs and delete stale `app.resource_enrichments` on resource URL change.
- `packages/database/src/health.ts` — default `requiredStageVersion` bumped to `"stage-10"`.
- `packages/database/src/index.ts` — export enrichment repository functions and types.
- `apps/api/src/resources-routes.ts` — register `registerEnrichmentRoutes()`.
- `apps/worker/src/index.ts` — register `ENRICHMENT_JOB_TYPE` handler & `cleanupExpiredAiUsageLedger`; readiness check updated to `"stage-10"`.
- `.env.worker.example` — sanitised placeholder AI configuration variables.
- `apps/web/src/api.ts` — add `"/api/ai"` to `PROTECTED_API_PREFIXES`.
- `apps/web/vite.config.ts` — add `|ai` to Vite dev-server `/api` proxy allowlist regex (lines 59–60; pre-existing private-beta build hunk at lines 42–53 left untouched).
- `apps/web/src/pages/AccountPages.tsx` — mount `AiPreferencesCard`.
- `apps/web/src/pages/ResourceDetailPage.tsx` — mount `EnrichmentPanel`.
- `scripts/review-archive.mjs` — add `--stage 10` archive option.
- Existing tests updated strictly for `stage-10` readiness, migration down counts, OpenAPI paths, and `app.user_preferences` worker column grant (`apps/api/src/api.test.ts`, `apps/api/src/extraction.integration.test.ts`, `apps/api/src/resources.integration.test.ts`, `apps/api/src/search.integration.test.ts`, `packages/database/src/database.integration.test.ts`, `packages/database/src/database.test.ts`, `packages/database/src/jobs.integration.test.ts`).
- `docs/decisions/0009-provider-independent-ai-integration.md` — marked Accepted (Stage 10).
- `docs/product/product-requirements.md` — updated implementation status line through Stage 10.

### Preserved Unrelated Files

- Migrations `0001`–`0010`: **0 diff lines**.
- `package-lock.json` and root dependency graph: **unchanged**.
- Pre-existing private-beta deployment prep files (`.env.example`, `apps/api/src/{app,config,email,index}.ts`, `apps/web/vite.config.ts`, `package.json` private-beta scripts, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `docs/deployment/`, `render.yaml`, `scripts/{db-migrate-prod,measure-prod-memory}.mjs`, `scripts/review-archive.mjs` `private-beta` branch): **untouched**.
