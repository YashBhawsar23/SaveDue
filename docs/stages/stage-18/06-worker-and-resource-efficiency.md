# Stage 18 — Worker and Resource-Efficiency Assessment

## Fixes Implemented

- **W-03 (`apps/worker/src/engine.ts`):** `runWorkerContinuous` now only skips poll backoff when `batch.claimed > 0`, eliminating the tight zero-delay DB spin loop when expired leases belonging to unsupported job types are reclaimed. Verified in `apps/worker/src/stage18.test.ts` (5× consecutive repeats).
- **W-04 (`packages/database/src/config.ts`):** `loadWorkerDatabaseConfig` no longer silently inherits the API's `DATABASE_POOL_MAX`; it stays at conservative default `3` unless `WORKER_DB_POOL_MAX` is explicitly set.
- **W-07 (`packages/shared/src/extraction.ts`):** Lowered `MAX_INFLIGHT_DNS` from `8` to `3` so stalled OS DNS lookups cannot saturate Node's default `UV_THREADPOOL_SIZE=4`.
- **W-10 & W-13 (`apps/worker/src/ai/adapters/groq.ts`):** Explicitly cancelled unread `res.body` streams on all non-2xx responses (`401/403`, `429`, `5xx`, other `!res.ok`) and replaced `Buffer.concat(chunks.map(Buffer.from))` with direct `Uint8Array` copy + `TextDecoder`.
- **W-11 (`apps/worker/src/extraction/parser.ts`):** Stopped mislabelling non-zero parser worker exits (e.g., V8 OOM) as `PARSE_TIMEOUT` outside an actual timeout; now reports `PARSE_FAILED`.
- **W-12 (`packages/shared/src/extraction.ts`):** Rewrote `truncateTextBounded` to compute UTF-8 byte lengths mathematically from `codePointAt` (zero `TextEncoder` / per-character `Uint8Array` allocations).
- **W-14 (`apps/worker/src/notifications/email-adapter.ts`):** Added `finally { reader.releaseLock(); }` in `readBoundedText`.

## Measured Local Runtime Footprint (Windows dev — NOT Linux 512 MB container)

Captured via `stage18-runtime-bench.mjs` against isolated PostgreSQL `18.6` (`127.0.0.1:55432`):

- **API Idle RSS:** `109.15 MB` (`113.55 MB` after 90 requests)
- **Endpoint latencies (30 samples each):**
  - `GET /health` (`200`): median **`1.67 ms`**, p95 **`2.78 ms`**
  - `GET /ready` (`200`): median **`3.46 ms`**, p95 **`7.44 ms`**
  - `GET /api/me` (`401`): median **`1.80 ms`**, p95 **`3.05 ms`**
- **Worker smoke mode (`--mode=smoke`):** exit `0`, duration `2,945.69 ms`, sampled peak RSS **`76.14 MB`**.

## Architectural Free-Tier Guidance for Stage 19

- **W-01 (Parser isolate memory):** Fresh extraction worker isolates allocate up to `96 MB` old + `32 MB` young + `4 MB` stack; run the extraction worker separately from the API or strictly enforce `EXTRACTION_CONCURRENCY=1` and re-measure on the target 512 MB Linux container.
- **W-02 (Neon Free auto-suspend):** Continuous 30s polling keeps managed free PostgreSQL awake 24/7; use `--mode=batch` / `--mode=cleanup` via external cron triggers under `NFR-COST-001`.
- Zero paid services, brokers, Redis, or headless browsers introduced.
