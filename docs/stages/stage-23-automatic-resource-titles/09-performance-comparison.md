# Stage 23 — Performance Comparison

## 1. Bundle Size Impact (Production Build)

Measured via Vite production builds on `feature-testing` before Stage 23 (`691aeac`) vs. Stage 23 (`apps/web/dist` and `apps/extension/dist`):

| Asset                                     | Pre-Stage 23 (raw / gzip) | Stage 23 (raw / gzip)     | Delta                    |
| ----------------------------------------- | ------------------------- | ------------------------- | ------------------------ |
| `apps/web/dist/assets/index-*.js`         | `343.81 kB` / `104.24 kB` | `343.81 kB` / `104.24 kB` | `0.00 kB` (unchanged)    |
| `apps/web/dist/assets/index-*.css`        | `66.41 kB` / `12.44 kB`   | `66.41 kB` / `12.44 kB`   | `0.00 kB` (unchanged)    |
| `apps/web/dist/assets/resources-api-*.js` | `15.82 kB` / `4.93 kB`    | `26.84 kB` / `9.21 kB`    | `+11.02 kB` / `+4.28 kB` |
| `apps/extension/dist/assets/capture-*.js` | `9.35 kB`                 | `14.49 kB` / `5.21 kB`    | `+5.14 kB` raw           |

The public homepage entry chunk (`index-*.js`) and stylesheet (`index-*.css`) are completely unchanged. The shared title engine (`@saved-resources/shared/resource-title`) is loaded only inside authenticated application routes and the extension capture handoff helper.

## 2. Parser & URL-Slug Micro-Benchmark

Measured locally on Node.js `v26.15.1` (Windows) after 5 warmup iterations using representative PwC (`JobPosting` JSON-LD + `<h1>` + generic `og:title`) and Aaj Tak (`og:title` + article body) HTML fixtures (~1.7 KB each):

| Operation                                                                | Iterations                 | Total Time  | Average per Item     |
| ------------------------------------------------------------------------ | -------------------------- | ----------- | -------------------- |
| `extractDocument()` (LinkeDOM + JSON-LD + Readability + quality scoring) | `100` (50 × 2 docs)        | `147.22 ms` | **`1.472 ms / doc`** |
| `resolveResourceDisplayTitle()` (URL-slug fallback path)                 | `20,000` (10,000 × 2 URLs) | `724.92 ms` | **`0.036 ms / URL`** |

Process memory (RSS) across the benchmark run:

- Before benchmark (after warmup): `70.76 MB`
- After 100 full DOM/JSON-LD/Readability parses + 20,000 URL-slug resolutions: `82.55 MB` (`+11.79 MB`)

This remains comfortably within the isolated extraction worker thread ceiling (`maxOldGenerationSizeMb: 96`) and the production `512 MB` memory budget.

## 3. Database & Network Efficiency

- **Zero extra HTTP requests:** Library, Dashboard, Related Resources, Reminders, and Notifications receive `extractedTitle` / `extraction.title` directly in existing summary queries (no N+1 detail fetches).
- **Zero extra AI provider calls:** Existing optional, consent-gated AI enrichment runs unchanged; Stage 23 only tightens prompt instructions and adds a zero-cost `evaluateTitleQuality()` gate before persistence.
- **Zero schema migrations:** Existing tables and indexes are reused; `LEFT JOIN LATERAL` for `e` in cursor anchor queries fetches at most one row by primary key (`resource_id`).
- **Bounded JSON-LD parsing:** Capped at 10 `<script type="application/ld+json">` tags, 64 KB per script, recursion depth 8, and 120 visited nodes using pure `JSON.parse()`.
