# Stage 18 — Baseline Performance and Resource Measurements

> **Measurement Note:** All metrics below are **local laboratory measurements** collected on Windows (`win32`), Node.js `v26.15.1`, isolated PostgreSQL `18.6` (`127.0.0.1:55432`), and headless Playwright Chromium against `vite preview` serving the production build (`apps/web/dist`). They are **not** real-user field Core Web Vitals (`INP`/`LCP`/`CLS`) and **not** Linux 512 MB container RSS figures.

## Baseline Frontend Bundle (`d0beea0` + pre-Stage-18 auth theme)

- **Total `dist/assets`:** 2 files
  - `index-CQ1QA2G-.js`: **`634,917 B`** (`171.01 kB` gzip) — triggered Vite `>500 kB` chunk warning
  - `index-BYjzr0yE.css`: **`58,190 B`** (`11.41 kB` gzip)
- **Bundle leak check:** `hasNodeProto: false`, `hasZod: false`, `hasJsxDev: false`, `hasOwner: true`, `hasEnrich: true`, `hasTanstack: true`.

| Route (Unauthenticated) | JS Bytes | JS Chunks | CSS Bytes | Median FCP (ms) | Median LCP (ms) | Median CLS | Median Wall (ms) | p95 Wall (ms) | Axe Violations |
| ----------------------- | -------: | --------: | --------: | --------------: | --------------: | ---------: | ---------------: | ------------: | -------------- |
| `/`                     |  634,917 |         1 |    58,190 |             496 |             496 |          0 |         1,208.69 |      1,295.03 | `[]`           |
| `/register`             |  634,917 |         1 |    58,190 |             380 |             380 |          0 |         1,080.54 |      1,142.62 | `[]`           |
| `/sign-in`              |  634,917 |         1 |    58,190 |             256 |             256 |          0 |         1,017.88 |      1,023.69 | `[]`           |
| `/forgot-password`      |  634,917 |         1 |    58,190 |             220 |             220 |          0 |           997.54 |        999.31 | `[]`           |

## Baseline PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` (Synthetic User, Post-`ANALYZE`, 5 Runs)

| Query                                 | 100 rows (med / p95 / hits / seq)  | 1,000 rows (med / p95 / hits / seq)   | 10,000 rows (med / p95 / hits / seq)     |
| ------------------------------------- | ---------------------------------- | ------------------------------------- | ---------------------------------------- |
| `resources_list_page_20` (correlated) | `1.954 / 15.722 ms` / `187` / yes  | `0.520 / 1.027 ms` / `266` / yes      | `0.572 / 1.315 ms` / `285` / yes         |
| `resources_list_page_20_joined`       | `0.924 / 1.385 ms` / `69` / yes    | `0.317 / 0.566 ms` / `146` / yes      | `0.393 / 0.545 ms` / `165` / yes         |
| `dashboard_inbox_limit_5`             | `0.155 / 0.213 ms` / `6` / yes     | `0.043 / 0.053 ms` / `4` / no         | `0.050 / 0.070 ms` / `3` / no            |
| `dashboard_notifications_expr_sort`   | `0.148 / 0.217 ms` / `8` / yes     | `0.887 / 1.258 ms` / `68` / yes       | **`10.464 / 13.148 ms` / `674` / yes**   |
| `dashboard_notifications_union_all`   | `0.275 / 0.311 ms` / `16` / yes    | `0.156 / 0.248 ms` / `36` / no        | `0.164 / 0.246 ms` / `36` / no           |
| `related_resources_current`           | `19.453 / 43.239 ms` / `468` / yes | `52.240 / 55.468 ms` / `10,423` / yes | `645.859 / 768.334 ms` / `140,439` / yes |
| `pending_auto_enrichments`            | `0.055 / 0.058 ms` / `2` / yes     | `0.221 / 0.320 ms` / `21` / yes       | **`1.829 / 2.261 ms` / `202` / yes**     |
| `bg_jobs_capacity_count` (0 rows)     | `0.077 / 0.181 ms` / `0` / yes     | `0.037 / 0.066 ms` / `0` / yes        | `0.025 / 0.044 ms` / `0` / yes           |
| `verifications_by_value`              | `0.117 / 0.211 ms` / `2` / yes     | `0.131 / 0.139 ms` / `16` / yes       | **`0.197 / 0.360 ms` / `31` / yes**      |
| `sessions_cleanup_scan`               | `0.239 / 0.252 ms` / `3` / yes     | `0.192 / 0.497 ms` / `10` / yes       | **`0.267 / 0.298 ms` / `18` / yes**      |

## Measurement Limitations

- Synthetic single-tenant data was seeded in `saved_resources_test` and deleted in `finally`.
- `app.background_jobs` had 0 rows during the synthetic benchmark, so PostgreSQL chose a zero-block Seq Scan; index `ix_bg_jobs_active_type_user` is verified created and reversible via `verify-migration-history.mjs`.
- Lighthouse CLI is not installed in `package.json`; Playwright `PerformanceObserver` + `axe-core` provided reproducible FCP/LCP/CLS/WCAG metrics without adding external dependencies.
