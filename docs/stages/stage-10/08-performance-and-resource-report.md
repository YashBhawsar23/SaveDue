# Stage 10 — Performance and Resource Report

## 1. Local Enrichment Overhead Benchmark

Measured via `scratch/perf-s10.mjs` (Node.js `26.15.1`, Windows host, mocked provider):

| Metric                                                                      | Measured Value                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Iterations                                                                  | `200`                                                        |
| Total overhead (allowlist + sensitive scan + prompt build + Zod validation) | `31.67 ms`                                                   |
| Average overhead per resource                                               | **`0.158 ms`**                                               |
| Max serialized user prompt payload                                          | **`7,219 B`** (within `8,192 B` cap)                         |
| Sample validated structured response                                        | **`789 B`** (within `32,768 B` cap)                          |
| Baseline RSS                                                                | `47.58 MB`                                                   |
| Sampled peak RSS                                                            | **`56.83 MB`** (comfortably within ~`512 MB` backend target) |

> **Benchmark caveat:** This micro-benchmark excludes external network RTT to Groq Cloud and PostgreSQL round-trips; real wall-clock enrichment duration is dominated by external provider inference latency (`PROVIDER_TIMEOUT_MS = 12,000 ms`).

## 2. Frontend Production Bundle Impact

Measured from `apps/web/dist` (`vite build`, Vite `8.4.5`):

| Asset                     | Stage 09                   | Stage 10                               | Delta               |
| ------------------------- | -------------------------- | -------------------------------------- | ------------------- |
| `dist/index.html`         | `0.70 kB` (`0.41 kB` gzip) | `0.70 kB` (`0.41 kB` gzip)             | `0 kB`              |
| `dist/assets/index-*.css` | —                          | `31.96 kB` (`6.76 kB` gzip)            | —                   |
| `dist/assets/index-*.js`  | `123.60 kB` gzip           | **`452.71 kB` raw / `128.14 kB` gzip** | **`+4.54 kB` gzip** |

- Zero new runtime dependencies added to `apps/web`, `apps/api`, `apps/worker`, `packages/database`, or `packages/shared`.
- Bundle secret/internal leak scan (`WEB_BUNDLE_LEAK_CHECK`) returned **`CLEAN`**.

## 3. Worker Memory & Concurrency Discipline

- Default AI enrichment concurrency is **`1`** (`AI_LIMITS.CONCURRENCY`) via the shared `createConcurrencyGate()` primitive, avoiding memory spikes or simultaneous burst pressure on low-RAM zero-cost hosts.
- Streaming response reader in `apps/worker/src/ai/adapters/groq.ts` aborts and releases the body stream immediately if `content-length` or received bytes exceed `2 × MAX_PROVIDER_RESPONSE_BYTES` (`65,536 B`).
- Database locks are released completely before dispatching any outbound HTTP request.
