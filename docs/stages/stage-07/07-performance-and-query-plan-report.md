# Stage 07 — Performance and Query Plan Report (Updated for Stage 07-R)

## 1. Benchmark Environment & Methodology

- **Script:** `scripts/benchmark-search.mjs`
- **Exact repeatable command:** `npm run build && node scripts/pg-local.mjs start && node scripts/benchmark-search.mjs && node scripts/pg-local.mjs stop` (requires `.env.test` pointing at the isolated verified test database on `127.0.0.1:55432`)
- **Safety guard:** Uses `createVerifiedTestDbGuard()` and `assertSameTestDatabaseTarget()`; never touches `saved_resources_dev` or system PostgreSQL on port 5432. Cleans synthetic `bench-%@example.invalid` rows and closes all acquired pools in `finally`.
- **Database:** Isolated PostgreSQL 18.6 (`127.0.0.1:55432`), total DB size `24 MB`
- **Runtime:** Node.js `v26.15.1`, Windows (`win32`), 4 CPUs
- **Process RSS:** `122.9 MB` (**Note:** combined benchmark + in-process Fastify `app.inject` process RSS — **not** a standalone production API server memory measurement).
- **Synthetic dataset:**
  - `small`: 50 resources (standard metadata)
  - `medium`: 250 resources (standard metadata)
  - `quotaRich`: 1,000 resources (descriptions capped at 900 chars, private notes capped at 1,200 chars, 4 tags on every even row / 2 tags on every odd row, 8 distinct tags, mixed active/archived & favourite flags)

## 2. Optimization Finding (`FIX-S7R-04`)

In the initial Stage 07-R expanded benchmark (`task-3084`), `quota_1000_20_term_search` measured **`1,064.55 ms` p50 (`1,436.96 ms` p99)** at the repository layer and **`1,041.88 ms` p50 (`1,181.49 ms` p99)** at the HTTP API layer because PostgreSQL inlined `CROSS JOIN LATERAL (SELECT SEARCH_DOC_EXPR AS doc)` and rebuilt `to_tsvector(...)` + correlated tag/note subplans once per term, while `string_agg(t.name, ' ' ORDER BY t.id)` sorted tags on every row unnecessarily.

**Fix applied in `packages/database/src/resources-repo.ts`:**

- Combined all pure lexical terms into a single `plainto_tsquery('simple', $combined)` expression so PostgreSQL evaluates `SEARCH_DOC_EXPR` **once per row** even on max 20-term queries.
- Removed the unneeded `ORDER BY t.id` inside `string_agg(t.name, ' ')`.

| Scenario (1,000 rich rows)                | Before p50 (ms) | After p50 (ms) | Before p99 (ms) | After p99 (ms) |   Speedup |
| ----------------------------------------- | --------------: | -------------: | --------------: | -------------: | --------: |
| `quota_1000_20_term_search` (repo)        |        1,064.55 |         266.32 |        1,436.96 |         302.26 | **4.00×** |
| `api_1000_20_term_search` (HTTP API)      |        1,041.88 |         277.03 |        1,181.49 |         331.09 | **3.76×** |
| `quota_1000_url_like_multi_term` (repo)   |          323.56 |          95.99 |          552.08 |         344.88 | **3.37×** |
| `api_1000_concurrent_4_broad_search` (4×) |          515.82 |         517.48 |        1,008.81 |         664.09 |  1.52×p99 |

## 3. Repository-Level Latency Results (Final Stage 07-R)

| Scenario                            | Samples | Concurrency | Cold (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Rows | Payload (B) | Errors |
| ----------------------------------- | ------: | ----------: | --------: | -------: | -------: | -------: | ---: | ----------: | -----: |
| `small_50_default_newest`           |      25 |           1 |      3.11 |     3.16 |     5.09 |     5.93 |   25 |      17,469 |      0 |
| `medium_250_broad_search`           |      25 |           1 |     29.61 |    22.90 |    35.83 |    41.51 |   25 |      17,911 |      0 |
| `quota_1000_sort_newest`            |      25 |           1 |      2.88 |     2.87 |     6.02 |     8.88 |   25 |      30,501 |      0 |
| `quota_1000_sort_oldest`            |      25 |           1 |      6.02 |     2.62 |     4.83 |     5.36 |   25 |      29,706 |      0 |
| `quota_1000_sort_updated`           |      25 |           1 |      2.22 |     2.61 |     5.18 |     5.23 |   25 |      36,793 |      0 |
| `quota_1000_sort_title_asc`         |      25 |           1 |      2.74 |     2.67 |     5.43 |    12.86 |   25 |      30,583 |      0 |
| `quota_1000_sort_title_desc`        |      25 |           1 |      4.17 |     2.47 |     5.43 |     6.26 |   25 |      29,724 |      0 |
| `quota_1000_page_2_newest`          |      25 |           1 |      3.07 |     2.93 |     5.37 |    27.27 |   25 |      29,603 |      0 |
| `quota_1000_sparse_title_search`    |      25 |           1 |    267.61 |   284.48 |   331.55 |   333.09 |    1 |       1,687 |      0 |
| `quota_1000_private_note_only`      |      25 |           1 |    299.74 |   285.67 |   335.56 |   358.60 |    1 |         775 |      0 |
| `quota_1000_tag_search`             |      25 |           1 |    307.82 |   291.47 |   329.38 |   617.09 |   25 |      36,775 |      0 |
| `quota_1000_cross_field_multi_term` |      25 |           1 |    294.34 |   282.29 |   325.62 |   329.79 |    0 |           2 |      0 |
| `quota_1000_url_like_multi_term`    |      25 |           1 |     94.03 |    95.99 |   324.25 |   344.88 |   25 |      41,248 |      0 |
| `quota_1000_20_term_search`         |      25 |           1 |    278.00 |   266.32 |   301.78 |   302.26 |    0 |           2 |      0 |
| `quota_1000_broad_plus_filters`     |      25 |           1 |     48.89 |    48.16 |    66.49 |    85.52 |   25 |      41,151 |      0 |

## 4. Authenticated HTTP API Latency Results (Fastify `app.inject` vs Real PG 18.6)

| Scenario                             | Samples | Concurrency | Cold (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Rows | Payload (B) | Errors |
| ------------------------------------ | ------: | ----------: | --------: | -------: | -------: | -------: | ---: | ----------: | -----: |
| `api_1000_default_newest`            |      20 |           1 |     10.91 |     7.19 |     9.99 |    12.05 |   25 |      28,966 |      0 |
| `api_1000_page_2_newest`             |      20 |           1 |      7.08 |     6.22 |    10.26 |    25.53 |   25 |      28,068 |      0 |
| `api_1000_sort_title_asc`            |      20 |           1 |      5.51 |     6.20 |     8.80 |     9.01 |   25 |      29,007 |      0 |
| `api_1000_broad_plus_filters`        |      20 |           1 |     51.25 |    55.55 |    67.83 |    69.45 |   25 |      39,616 |      0 |
| `api_1000_20_term_search`            |      20 |           1 |    299.95 |   277.03 |   329.32 |   331.09 |    0 |          30 |      0 |
| `api_1000_concurrent_4_broad_search` |      20 |           4 |    272.23 |   517.48 |   646.75 |   664.09 |   25 |      39,708 |      0 |

## 5. Observed `EXPLAIN (ANALYZE, BUFFERS)` Highlights (Post-Optimization)

- **`titleAsc`:** `Index Scan` using `ix_resources_user_title_sort` (`actual time=0.020..0.037 ms`, `Execution Time: 0.091 ms`, `shared hit=12`).
- **`updatedSort`:** `Index Only Scan` using `ix_resources_user_updated_id` (`actual time=0.182..0.188 ms`, `Execution Time: 0.227 ms`, `shared hit=4`).
- **`lateralPrivateNote`:** `Index Scan` using `ix_resources_user_updated_id` + owner-scoped `to_tsvector('simple', ...)` filter across all 1,000 rich rows (`Execution Time: 302.869 ms`, `shared hit=6349`, `Rows Removed by Filter: 999`).

## 6. Index Footprint (`app.resources`, Post-Optimization)

| Index                                  |   Size |
| -------------------------------------- | -----: |
| `uq_resources_user_normalised_url`     | 872 kB |
| `ix_resources_user_created_id`         | 704 kB |
| `uq_resource_owner`                    | 616 kB |
| `ix_resources_user_title_sort`         | 280 kB |
| `ix_resources_user_status_fav_created` | 216 kB |
| `ix_resources_user_updated_id`         | 160 kB |
| `resources_pkey`                       | 232 kB |
| `ix_resource_category`                 |  16 kB |

> **Note:** `ix_resources_user_title_sort` indexes `(user_id, (lower(COALESCE(NULLIF(btrim(user_title), ''), normalised_url)) COLLATE "C"), id)` — using `normalised_url` (not `original_url`) as its untitled fallback, matching `TITLE_SORT_EXPR` in `packages/database/src/resources-repo.ts`.

## 7. Historical Baseline (Pre-Rich Stage 07 Run)

Prior Stage 07 measurements on smaller/sparser synthetic rows (1 tag on even rows, short descriptions/notes) recorded `2.10–2.42 ms` p50 for indexed sorts, `12.51 ms` p50 for broad+filtered search, and `62.20–63.54 ms` p50 for sparse FTS (`rssMB: 93.9`). Those figures are retained here for historical comparison; the richer Stage 07-R workload above reflects realistic near-quota libraries more conservatively.
