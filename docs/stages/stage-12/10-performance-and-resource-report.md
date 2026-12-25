# Stage 12 / 12-R — Performance and Resource Report

Measured locally against real PostgreSQL `18.6` (Node.js `26.15.1`, isolated cluster on `127.0.0.1:55432`) via `s12-bench.mjs`.

## 1. Real PostgreSQL Benchmark (`100` & `1,000` Reminders — Stage 12-R)

Dataset mix: `20%` cancelled, `20%` future, `30%` pre-delivered, `30%` pending due.

| Metric                             | `100` Reminders | `1,000` Reminders                         |
| ---------------------------------- | --------------- | ----------------------------------------- |
| Pre-delivered                      | `30`            | `300`                                     |
| Pending due discovered             | `30`            | `300`                                     |
| Bounded batches (`50`/batch)       | `2`             | `7`                                       |
| Total discovery wall time          | `52.08 ms`      | `5384.03 ms` (~`769 ms`/batch)            |
| Duplicate occurrences              | `0`             | `0`                                       |
| Unread count (`EXPLAIN ANALYZE`)   | `0.280 ms`      | `0.329 ms`                                |
| Paginated list (`EXPLAIN ANALYZE`) | `2.777 ms`      | `113.148 ms` (`6,002` shared buffer hits) |
| `app.notifications` total size     | `80 kB`         | `336 kB`                                  |
| `app.notification_deliveries` size | `128 kB`        | `536 kB`                                  |
| Process RSS                        | `65.8 MB`       | `84.4 MB`                                 |

- Stage 12 pre-remediation discovery baseline was `47.00 ms` (`100`) / `966.93 ms` (`1,000`). The Stage 12-R increase at `1,000` rows stems from two-phase canonical `users -> resources -> reminders` row locking + Part A stranded-delivery reconciliation + un-`ANALYZE`d single-burst inserts. Canonical lock order is retained intentionally to eliminate deadlock risk against concurrent domain mutations.
- Peak RSS (`84.4 MB`) remains well within the **512 MB** free-tier RAM target (`< 17%`).

## 2. Frontend Bundle Growth

- Stage 11-R baseline: `493.00 kB` raw / `137.33 kB` gzip (`index-*.js`).
- Stage 12 production build: `508.18 kB` raw / `140.47 kB` gzip (`+15.18 kB` raw / `+3.14 kB` gzip; CSS `33.29 kB` raw / `6.99 kB` gzip).
- Vite emitted an informational `> 500 kB` chunk-size notice (`508.18 kB`). Route-level code splitting can be evaluated during Stage 18 performance tuning without expanding Stage 12 scope.

## 3. Free-Tier Compatibility (`NFR-COST-001`)

- Recurring infrastructure cost: **₹0 (\$0) / month**.
- Zero new runtime dependencies added; zero Redis/brokers/WebSockets/always-on timers required.
- Both `worker:batch` and `node apps/worker/dist/index.js --mode=dispatch` perform bounded discovery + processing + exit cleanly for free cron triggers.
