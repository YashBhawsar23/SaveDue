# 08 — Performance and Resource Report

## 1. Benchmark Methodology

Executed via [benchmark-queue.mjs](../../../scripts/benchmark-queue.mjs) against isolated **live PostgreSQL `18.6`** (`127.0.0.1:55432`) on Windows (`win32`, Node.js `v26.15.1`) using the restricted `saved_resources_test_app` and `saved_resources_test_worker` roles. No mocks were used.

> **Caveat:** Local loopback measurements are baseline estimates only — remote managed PostgreSQL RTT and container cgroup limits (Render/Neon free tiers) are **NOT VERIFIED**.

## 2. Stage 08 vs Stage 08-R Live Comparison

Stage 08-R replaces single-statement `now()` fenced updates with **lock-first explicit transactions** (`SELECT ... FOR UPDATE` + fresh `clock_timestamp()` + bounded `SET LOCAL` timeouts) and adds **capacity-aware slot claiming** (`batchSize: 1` per free slot + `verifyClaimedJobFenceForStart` pre-start check). Safety and boundedness intentionally take precedence over peak synthetic throughput.

| Metric                                | Stage 08 (100 jobs)     | Stage 08-R (100 jobs)           | Stage 08 (1,000 jobs)      | Stage 08-R (1,000 jobs)         |
| ------------------------------------- | ----------------------- | ------------------------------- | -------------------------- | ------------------------------- |
| Enqueue total (single tx)             | `182.08 ms`             | `233.43 ms`                     | `1,042.62 ms`              | `1,260.05 ms`                   |
| Enqueue `p50` / `p95`                 | `1.37` / `2.10 ms`      | `1.46` / `3.57 ms`              | `0.95` / `1.51 ms`         | `1.02` / `2.13 ms`              |
| Concurrent claim (`40` / `2` workers) | `64.21 ms` (`40/40`)    | `95.56 ms` (`40/40`)            | `5.99 ms` (`40/40`)        | `11.29 ms` (`40/40`)            |
| Expired-lease reclaim (`40`)          | `6.36 ms`               | `5.83 ms`                       | `4.47 ms`                  | `5.03 ms`                       |
| Engine batch (`c=2`, `50`/`100` jobs) | _(raw drain only)_      | `342 ms` (**`146.2 jobs/sec`**) | _(raw drain only)_         | `558 ms` (**`179.2 jobs/sec`**) |
| Max concurrent / outstanding claims   | _(prefetched 10)_       | **`2` / `2`**                   | _(prefetched 10)_          | **`2` / `2`**                   |
| Duplicate or stale invocations        | —                       | **`0`**                         | —                          | **`0`**                         |
| Raw claim+complete drain throughput   | `604.6 jobs/sec`        | `332.2 jobs/sec`                | `750.4 jobs/sec`           | `378.3 jobs/sec`                |
| Table / indexes / total size          | `40` / `144` / `216 kB` | `56` / `144` / `232 kB`         | `288` / `944` / `1,264 kB` | `456` / `872` / `1,360 kB`      |
| Process RSS / PG pool connections     | `75.9 MB` / —           | `80.5 MB` / `2`                 | `95.1 MB` / —              | `107.3 MB` / `2`                |

## 3. Analysis

- **~2× raw completion throughput difference** (`750.4` → `378.3 jobs/sec`): expected cost of `runLockedFencedMutation()` opening an explicit transaction with `SET LOCAL statement_timeout`, `SET LOCAL lock_timeout`, `SELECT ... FOR UPDATE`, and fresh `clock_timestamp()` evaluation so row-lock contention can never permit stale lease mutations.
- **Zero prefetch waste:** `maxOutstandingClaims` equals `maxConcurrentHandlers` (`2`/`2`), and `duplicateOrStaleInvocations === 0` across both datasets.
- **Memory & connection footprint:** `107.3 MB` RSS and `2` pooled connections stay well inside the `512 MB` free-tier backend target (`NFR-COST-001`).
