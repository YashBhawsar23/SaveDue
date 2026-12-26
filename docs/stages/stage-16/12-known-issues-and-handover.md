# Stage 16 — Known Issues and Handover

## 1. Implemented & Verified (Stage 16 + Stage 16-R)

- Deterministic owner-scoped related-resource discovery (`GET /api/resources/:resourceId/related`, **two SELECT statements** inside one `REPEATABLE READ READ ONLY` transaction under `FORCE RLS`, explicit owner predicates, bracket-aware IPv6/IDN/port hostname SQL, personal-note exclusion, `cache-control: no-store`, expected-session-context check, `limit` `1..10`).
- `RelatedResourcesPanel` on `ResourceDetailPage` with pure Zod-free `isRelatedResourcesResponse`, `AbortSignal`, session-generation binding, delayed cross-session discard, `401` expiry redirect, non-blocking owner-scoped `invalidateRelatedResources` across 7 mutation paths, extraction completion refresh, `role="status"` loading skeleton, `320px` wrapping, honest non-AI disclosure, and reason badges.
- Reproducible retrieval evaluation harness (`scripts/eval-retrieval.mjs`) using `createVerifiedTestDbGuard()`, programmatic threshold enforcement, IPv6 false-positive check, and keyword-only check on 100- and 1,000-resource synthetic libraries.
- Comprehensive unit tests (`packages/shared/src/intelligence.test.ts`, `apps/web/src/stage16.test.tsx`), fail-closed integration tests (`apps/api/src/intelligence.integration.test.ts`, `apps/api/src/integration-cleanup.test.ts`), and real-browser Playwright + axe test (`tests/e2e/stage16.spec.ts` + visually inspected desktop & `320px` screenshots).

## 2. Explicitly Not Implemented / Deferred

- **Semantic / vector search (`pgvector` + embeddings):** Blocked by `NFR-COST-001` + privacy/commercial-use constraints across evaluated free providers (see official URLs in `04-provider-and-zero-cost-assessment.md`) and ~512 MB RAM target (local ONNX models). Not installed or faked.
- **Stage 14 (Import, Export & Data Portability):** Explicitly deferred by project owner.
- **Stage 15 (Browser Extension):** Explicitly deferred by project owner.
- **Persisted smart collections / saved-search CRUD:** Not justified; existing Stage 07 filters and Stage 13 dashboard sections cover these views cleanly.

## 3. Known Limitations & Future Considerations

- **Related-resource latency at scale:** `176.02 ms` at 1,000 active rows in Stage 16-R due to query-time `to_tsvector()` computation. Candidate for GIN/stored `tsvector` optimisation in Stage 18 if large single-user libraries become common.
- **Memory profiling:** Process RSS delta was not separately profiled during Stage 16-R (deferred to Stage 18).
- **Lexical synonym gap:** Exact/keyword queries achieve `1.000` Recall@5, while synonym query `"make database faster"` achieves `0.000`. Revisit semantic embeddings only if a `₹0`, non-training, commercially permitted provider or dedicated compute tier becomes available.
- **Local PostgreSQL `pgvector`:** Not installed in local PostgreSQL 18.6.
- **Monolithic test CPU contention:** Under full parallel runs, `stage03r2 > DEADLOCK-FIX` (`20024ms`) and `auth.spec.ts` (`45.0s`) hit default timeouts; both passed cleanly solo (`17385ms` and `26.8s`).
- **Remote CI:** Pending post-approval commit & push; stopped cleanly at independent-review gate.
- **Pre-existing private-beta files & Stage 16 archive:** Preserved untouched (`F:\saved-resources-stage-16-review.zip` preserved alongside `F:\saved-resources-stage-16-r-review.zip`).
