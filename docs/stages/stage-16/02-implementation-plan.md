# Stage 16 — Implementation Plan

## 1. Evidence-Based Scope Decision

Following the mandatory feasibility assessment (`03` and `04`), Stage 16 adopts an honest, zero-cost, zero-dependency, zero-migration architecture:

- **IMPLEMENTED:**
  1. **Deterministic Related-Resource Discovery** (`GET /api/resources/:resourceId/related`, single-query owner-scoped RLS SQL, `RelatedResourcesPanel` on `ResourceDetailPage`, honest non-AI disclosure, zero private-note leakage).
  2. **Reproducible Retrieval Quality & Latency Evaluation Harness** (`scripts/eval-retrieval.mjs` on synthetic 100- and 1,000-resource multi-user PostgreSQL libraries).
  3. **Usage Metering Reuse Verification** (reuses Stage 10 `app.ai_usage_ledger` without creating a duplicate quota system).
- **NOT IMPLEMENTED (DEFERRED):**
  - `pgvector` + external embedding API (blocked by cost/privacy/commercial-use constraints).
  - Local ONNX/transformer embedding inference (blocked by ~512 MB RAM container target & native dependency bloat).
  - Duplicate saved-search CRUD or persisted smart collections (covered cleanly by Stage 07 filters and Stage 13 dashboard sections).
  - Database migration `0015` (unnecessary without vector storage; migrations `0001`–`0014` remain untouched).

## 2. Files Added / Modified

- **New:** `packages/shared/src/intelligence.ts`, `packages/shared/src/intelligence.test.ts`
- **New:** `packages/database/src/related-resources-repo.ts`
- **New:** `apps/api/src/intelligence.integration.test.ts`
- **New:** `apps/web/src/components/resources/RelatedResourcesPanel.tsx`, `apps/web/src/stage16.test.tsx`
- **New:** `scripts/eval-retrieval.mjs`
- **New:** `docs/decisions/0024-deterministic-related-resources-and-deferred-embeddings.md`
- **New:** `docs/stages/stage-16/01-*.md` through `12-*.md`
- **Modified:** `packages/shared/src/index.ts`, `packages/database/src/index.ts`, `apps/api/src/resources-routes.ts`, `apps/web/src/lib/query-keys.ts`, `apps/web/src/lib/resources-api.ts`, `apps/web/src/pages/ResourceDetailPage.tsx`, `docs/product/development-roadmap.md`, `scripts/review-archive.mjs`
