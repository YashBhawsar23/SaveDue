# Stage 18 — Before-and-After Performance Report

## Frontend Bundle & Route Loading (Production `vite build` + Chromium `vite preview`, Median of 3 Runs)

| Metric                                                   |            Before (Baseline) |                 After (Stage 18) | Delta                        |
| -------------------------------------------------------- | ---------------------------: | -------------------------------: | ---------------------------- |
| Vite `>500 kB` warning                                   |        Present (`634.92 kB`) |     **None (`348.08 kB` entry)** | Warning eliminated           |
| Entry chunk JS (`index-*.js`)                            | `634,917 B` (`171.01 kB` gz) | **`348,157 B` (`103.84 kB` gz)** | **-45.2% raw / -39.3% gz**   |
| `/` downloaded JS                                        |        `634,917 B` (1 chunk) |        **`347,735 B` (1 chunk)** | **-45.2%**                   |
| `/register` downloaded JS                                |        `634,917 B` (1 chunk) |       **`368,981 B` (5 chunks)** | **-41.9%**                   |
| `/sign-in` downloaded JS                                 |        `634,917 B` (1 chunk) |       **`368,981 B` (5 chunks)** | **-41.9%**                   |
| `/forgot-password` downloaded JS                         |        `634,917 B` (1 chunk) |       **`368,981 B` (5 chunks)** | **-41.9%**                   |
| `/app/owner` downloaded JS                               |                  `634,917 B` |       **`410,063 B` (9 chunks)** | **-35.4%**                   |
| `/app/dashboard` downloaded JS (ordinary user)           |    `634,917 B` (incl. owner) | **`447,083 B` (no owner chunk)** | **-29.6%**                   |
| `/app/resources/:id` downloaded JS                       |                  `634,917 B` | **`484,236 B` (no owner chunk)** | **-23.7%**                   |
| `/` CLS                                                  |                     `0.0000` |                     **`0.0000`** | Unchanged                    |
| `/register` CLS (first split → reserved fallback)        |           `0.0487` (interim) |                     **`0.0022`** | **22× lower than interim**   |
| `/sign-in` CLS (first split → reserved fallback)         |           `0.0442` (interim) |                     **`0.0038`** | **11.6× lower than interim** |
| `/forgot-password` CLS (first split → reserved fallback) |           `0.0179` (interim) |                     **`0.0049`** | **3.7× lower than interim**  |

## PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` (10,000 Synthetic Resources, 5 Runs)

| Query                                                                           | Baseline Median / Hits / SeqScan                                                 | After Stage 18 Median / Hits / SeqScan         | Improvement                                               |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------- |
| `dashboard_notifications` (5k notifs)                                           | `12.177 ms` / `1,344` / yes                                                      | **`0.137 ms` / `36` / no**                     | **88.9× faster, -97.3% hits**                             |
| `pending_auto_enrichments`                                                      | `1.829 ms` / `202` / yes                                                         | **`0.051 ms` / `12` / no**                     | **35.9× faster, -94.1% hits**                             |
| `sessions_cleanup_scan`                                                         | `0.267 ms` / `18` / yes                                                          | **`0.033 ms` / `4` / no**                      | **8.1× faster, -77.8% hits**                              |
| `verifications_by_value`                                                        | `0.197 ms` / `31` / yes                                                          | **`0.037 ms` / `3` / no**                      | **5.3× faster, -90.3% hits**                              |
| `resources_list_page_20` (1k un-analyzed in `organisation.integration.test.ts`) | `27.646 ms` / `2,579` (plain join); `352.718 ms` / `507,587` (un-fenced lateral) | **`1.169 ms` / `237`** (`LATERAL ... LIMIT 1`) | **23.6× faster vs plain join, 301× vs un-fenced lateral** |
| `jobs-repo.ts` `withDeadlineTransaction` timeout round-trips                    | `10` SQL statements (2 queries)                                                  | **`7` SQL statements**                         | **-50% timeout round-trips**                              |
| `related_resources` (10k active rows, Stage 18-R interleaved A/B)               | `746.753 ms` / `141,657` / yes (`p95 979.271 ms`)                                | **`481.623 ms` / `2,127`** (`p95 538.510 ms`)  | **`1.55×` faster (-35.5%), -98.5% hits (`66.6×` fewer)**  |

## Live Authenticated API & Concurrent Worker Benchmark (Stage 18-R2 Final, 151 Resources)

Captured via [benchmark-stage18.mjs](file:///F:/saved-resources/scripts/benchmark-stage18.mjs) → [stage18-r2-benchmark.json](file:///F:/saved-resources/docs/stages/stage-18/benchmarks/stage18-r2-benchmark.json) (isolated PostgreSQL 18.6, Windows local host — NOT Linux 512 MB production container; strict `A,B,A,B,A,B,A,B,A,B` alternation on complete production `related-resources-repo.ts` SQL with `rankingParity: true` verified at every scale):

- **Interleaved production A/B `related_resources`:**
  - `100` rows: `32.731 ms` (`628` hits, p95 `36.151 ms`) → **`17.672 ms` (`175` hits, `-72.1%`, p95 `21.759 ms`, `-39.8%`)**
  - `1,000` rows: `213.061 ms` (`13,827` hits, p95 `382.114 ms`) → **`173.040 ms` (`2,563` hits, `-81.5%`, p95 `182.588 ms`, `-18.8%` faster)**
  - `10,000` rows: `2,215.737 ms` (`91,281` hits, p95 `4,663.019 ms`) → **`1,385.531 ms` (`3,512` hits, `1.60×` faster / `26.0×` fewer hits, p95 `2,502.387 ms`)**
- **Endpoints (15 samples each, every sample asserted strictly against expected HTTP status):** `POST /api/resources` `13.17 ms` (`201`), Dashboard `38.376 ms` med / `41.685 ms` p95 (`25.60 req/s`), Library `12.188 ms` med / `15.388 ms` p95 (`80.14 req/s`), Search `23.307 ms` med / `39.633 ms` p95 (`38.64 req/s`), Detail `9.407 ms` med / `18.871 ms` p95 (`102.07 req/s`), Related `43.900 ms` med / `63.158 ms` p95 (`20.75 req/s`), Reminders `8.117 ms` med / `9.053 ms` p95 (`122.38 req/s`), Notifications `7.746 ms` med / `8.602 ms` p95 (`127.27 req/s`).
- **Concurrent with `empty_queue_discovery_only` worker `--mode=batch` (`exitCode: 0`, `1,299.68 ms`, sampled RSS `71.79 MB`; 0 queued jobs, 0 due reminders, 0 pending auto-enrichments — does NOT represent active job execution or peak extraction-parser memory):** Dashboard `61.773 ms` med / `95.405 ms` p95 (`14.78 req/s`), Library `15.895 ms` med / `18.050 ms` p95 (`62.00 req/s`).
- **Memory / connections / lag:** API idle `108.41 MB`, post-load `132.97 MB`; active DB connections `5`; driver event-loop lag `30.93 ms` med / `34.93 ms` p95.
