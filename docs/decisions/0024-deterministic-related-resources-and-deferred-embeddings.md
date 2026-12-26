# ADR-0024: Deterministic Related-Resource Discovery and Deferred Semantic Embeddings

- **Status:** Accepted (Stage 16)
- **Date:** 2026-12-26
- **Baseline:** `d04bae7` (PR #14, Stage 13.1 approved)

## Context

Stage 16 evaluates introducing `pgvector` semantic search, related-resource discovery, smart collections, and usage metering while maintaining:

- `NFR-COST-001`: ₹0 / $0 monthly recurring infrastructure cost (no credit-card billing or paid overages).
- Strict user privacy (no training or human review on private saved links/queries).
- Commercial-use compatibility and ~512 MB RAM combined backend+worker container target.
- Zero unnecessary dependencies and strict RLS isolation.

## Evidence

1. **Groq (Stage 10 provider):** Does not expose an embeddings endpoint.
2. **Google Gemini API (`gemini-embedding-001`) free tier:** Terms permit using inputs for model training and human review outside EEA/CH/UK and warn against confidential/personal data.
3. **Cohere trial key:** Restricted to non-commercial evaluation (1,000 calls/month cap).
4. **Hugging Face Inference Providers:** Free accounts receive $0 monthly credits.
5. **Local ONNX / transformer models:** Add ~150–400 MB+ RAM/runtime footprint, risking OOM in ~512 MB constrained hosting.
6. **Local PostgreSQL 18.6:** `pgvector` extension is not installed locally.

## Decision

1. **Defer `pgvector` and external/local embedding generation** until a compliant `₹0`, non-training, commercially permitted embedding generator (or dedicated compute tier) is available. Do not fake semantic search or add migration `0015`.
2. **Implement deterministic, zero-cost, owner-scoped related-resource discovery** (`GET /api/resources/:resourceId/related`) executing **two parameterised SELECT statements inside one `REPEATABLE READ READ ONLY` user-scoped transaction** using shared tags (`+4`), same category (`+3`), bracket-aware normalised hostname (`+2`), and lexical overlap (`LEAST(4, ts_rank_cd * 2)`) over account-private metadata processed strictly locally inside PostgreSQL (`user_title`, `user_description`, `extracted_title`), explicitly excluding personal notes, archived resources, source resource, and foreign users under `FORCE RLS`.
3. **Reuse Stage 10 `app.ai_usage_ledger`** and Stage 07/13 filters/dashboard views without duplicating quota tables or smart-collection CRUD.
4. **Provide reproducible retrieval evaluation** (`scripts/eval-retrieval.mjs`) documenting both exact-match strengths (`1.000` Recall@5) and the lexical synonym gap (`0.000` Recall@5 on `"make database faster"`).

## Consequences

- Zero new runtime dependencies, zero new infrastructure cost, zero new migrations (`0001`–`0014` intact), and zero external privacy exposure.
- Users immediately gain honest, local, fast related-resource discovery on `ResourceDetailPage`.
- Semantic search remains honestly documented and unblocked for future re-evaluation when constraints permit.
