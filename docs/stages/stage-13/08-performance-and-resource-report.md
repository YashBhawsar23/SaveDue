# Stage 13 — Performance and Resource Report

## 1. Dashboard API Benchmark (`s13-bench.mjs`, isolated PostgreSQL 18.6)

Measured against seeded accounts containing mixed active/archived resources, lifecycle statuses (`unreviewed`/`reviewed`/`completed`), favourites, overdue and upcoming scheduled reminders, extraction/enrichment rows, and read/unread notifications after `ANALYZE`:

| Metric                                    |                100 Resources |              1,000 Resources |
| ----------------------------------------- | ---------------------------: | ---------------------------: |
| SQL data queries per snapshot             |                          `5` |                          `5` |
| Latency `p50`                             |                   `20.74 ms` |                   `25.66 ms` |
| Latency `p95`                             |                   `98.55 ms` |                   `45.51 ms` |
| JSON payload size                         | `16,583 bytes` (~`16.2 KiB`) | `16,666 bytes` (~`16.3 KiB`) |
| Process RSS                               |                    `66.9 MB` |                    `70.9 MB` |
| `EXPLAIN ANALYZE` resources agg execution |                   `0.322 ms` |                   `1.402 ms` |
| `EXPLAIN ANALYZE` resources agg planning  |                   `8.835 ms` |                   `9.040 ms` |
| `EXPLAIN ANALYZE` buffers                 |              `shared hit=89` |              `shared hit=80` |

Payload size stays practically flat (~`16.3 KiB`, well under the `64 KiB` integration test ceiling) between 100 and 1,000 resources because every preview list is strictly capped at `DASHBOARD_PREVIEW_LIMIT = 5`. Query count stays constant at `5`.

## 2. Production Web Bundle Comparison (vs Stage 12 Baseline)

Built with `vite v8.4.5`:

| Asset                     |                  Stage 12 Baseline |                     Stage 13 Final |                             Delta |
| ------------------------- | ---------------------------------: | ---------------------------------: | --------------------------------: |
| `dist/index.html`         |                                  — |     `0.70 kB` raw / `0.40 kB` gzip |                                 — |
| `dist/assets/index-*.css` |                                  — |    `34.00 kB` raw / `7.08 kB` gzip |                                 — |
| `dist/assets/index-*.js`  | `508.18 kB` raw / `140.47 kB` gzip | `537.17 kB` raw / `145.44 kB` gzip | `+28.99 kB` raw (`+4.97 kB` gzip) |

- Vite's informational `> 500 kB` chunk warning remains present (pre-existing since Stage 12). Route-level code splitting is scheduled for Stage 18.
- Web bundle growth stayed modest (`+4.97 kB` gzip) with zero new runtime dependencies.

## 3. Free-Tier Hosting Headroom (`NFR-COST-001`)

- Measured Node benchmark process RSS (`70.9 MB` at 1,000 resources) remains well within the ~`512 MB` backend deployment budget.
- Zero background polling loops added on the client (`AppShell` remains the sole owner of `queryKeys.notificationUnreadCount(userId)`).
