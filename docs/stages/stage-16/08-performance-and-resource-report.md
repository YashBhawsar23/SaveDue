# Stage 16 — Performance and Resource Report

## 1. Runtime Memory & Dependency Impact

- **New runtime dependencies:** **`0`** (zero ONNX, transformer, vector, or broker packages added).
- **New infrastructure services:** **`0`** (zero Redis, Qdrant, Chroma, Pinecone, or external embedding APIs).
- **Memory impact (estimated, NOT separately RSS-profiled in Stage 16-R):** Expected negligible steady-state delta because no new pools, models, caches, or background workers were added. Production process RSS delta was **not measured** directly by `scripts/eval-retrieval.mjs` (deferred to Stage 18 load/memory profiling).
- **Database storage & index overhead (measured):** **`0` bytes** of new vector columns or HNSW/IVFFlat indexes (no migration `0015`).

## 2. Query Latency Measurements (Measured, Stage 16-R on PostgreSQL 18.6)

- **100-resource user library:**
  - Lexical search avg / max: **`34.74 ms` / `86.78 ms`**
  - Related resources (2 SELECTs inside `REPEATABLE READ READ ONLY`): **`68.27 ms`** (zero N+1 queries)
- **1,000-resource user library:**
  - Lexical search avg / max: **`77.08 ms` / `80.98 ms`**
  - Related resources (2 SELECTs inside `REPEATABLE READ READ ONLY`): **`176.02 ms`** (evaluates `to_tsvector()` over active owned rows)
  - _Observation:_ Acceptable for single-user interactive detail views at `<= 1,000` resources; if individual libraries grow past ~5,000 active links, adding a stored generated `tsvector` column + GIN index or caching related results can be evaluated in Stage 18.

## 3. Rate Limits & Safety Bounds

- `GET /api/resources/:resourceId/related` enforces `res:read` rate limits, bounded `limit` (`1..10`, default `5`), `cache-control: no-store`, and at most `12` unique keyword tokens per source resource.
