# Stage 04 — Verification Report

- **Updated:** 2026-12-22 (Stage 04-R final verification)
- **Environment:** Windows · Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)

## 1. Command & Suite Summary

| Check                                                                  | Result                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm ci`                                                               | exit `0` — `389` packages added (`401` audited), `0` vulnerabilities (existing npm 11 `allowScripts` notice for `esbuild@0.28.2` unchanged)                              |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | exit `0` — `0` lint errors/warnings, 5/5 typechecks, **`13/13` unit files (`111/111` tests)**, 5/5 builds (`apps/web` JS `276.55 kB` / `79.18 kB` gzip)                  |
| `npm run test:coverage` (unit-only V8)                                 | All files **`48.31%` Stmts / `49.53%` Branch / `44.08%` Funcs / `49.1%` Lines**; **`resource-url.ts`: `91.66%` Stmts / `91.46%` Branch / `100%` Funcs / `93.16%` Lines** |
| `npm audit`                                                            | exit `0` — **`found 0 vulnerabilities`**                                                                                                                                 |
| `db:status` (dev DB untouched)                                         | `0001`–`0004` applied; `pending: []`; `{"stageVersion":"stage-04","rls":true,"force_rls":true,"devUsers":0,"devResources":0}`                                            |
| Migration `0004` rollback + reapply (`--target=test` ONLY)             | `down` → `stage-03`, `resourcesTable: null`, `stage03Tables: 6`; `up` → `stage-04`, `rls: true`, `force_rls: true`, `policies: 4`, `3` indexes, `20` constraints         |
| `resources.integration.test.ts` (2 consecutive runs)                   | Run 1: **`7/7` passed** (`25.89s` / `29.37s`) · Run 2: **`7/7` passed** (`26.44s` / `30.10s`) on PostgreSQL `18.6`                                                       |
| `npm run test:integration` (full 6-file PG `18.6` suite)               | exit `0` — **`6/6` files, `40/40` tests passed** (`97.30s`)                                                                                                              |
| `npm run test:e2e` (Chromium `1260` + axe + nav contrast + renewal)    | exit `0` — **`1/1` passed** (`26.1s` test / `36.1s` total)                                                                                                               |
| `npm run dev:worker`                                                   | exit `0` (`worker.smoke_complete`, `processedJobs: 0`)                                                                                                                   |
| Web bundle boundary check                                              | `WEB_BUNDLE_SECRET_HITS=0`                                                                                                                                               |
| Isolated PostgreSQL `18.6` shutdown                                    | Stopped cleanly                                                                                                                                                          |

## 2. Benchmarks & `EXPLAIN (ANALYZE, BUFFERS)`

### Stage 04 — 10,000-Resource Benchmark (`saved_resources_test`, `10 × 1,000`)

- **Process RSS:** `59 MB` start → `73 MB` end
- **Latencies (30 samples each):** `create` `4.08 / 5.66 ms` · `duplicateDetect` `2.62 / 3.86 ms` · `getById` `1.47 / 2.19 ms` · `listPage25On1000` `2.55 / 4.41 ms` · `updateUrl` `3.60 / 4.52 ms` · `deleteById` `2.13 / 2.98 ms`
- **Duplicate lookup plan (`uq_resources_user_normalised_url`):** direct `Index Scan`, `0.102 ms`, `4` shared buffer hits.
- **Listing plan (`ix_resources_user_created_id`):** `Bitmap Index Scan` + `Top-N heapsort (38 kB)`, `1.424 ms`, `45` shared buffer hits (table not `ANALYZE`d after bulk seed).

### Stage 04-R — Owner-Lock Latency Sanity Check (`app.users FOR UPDATE` on all 3 writes)

Executed on disposable `saved_resources_test` (`30` samples each, synthetic user deleted immediately after):

- `create`: median `4.40 ms`, p95 `9.95 ms`, max `21.73 ms`
- `update`: median `5.17 ms`, p95 `9.83 ms`, max `10.07 ms`
- `delete`: median `1.71 ms`, p95 `7.25 ms`, max `8.39 ms`

## 3. Limitations & Unverified Items

- Local Windows latencies/RSS do not establish production free-tier container performance (re-measure in Stage 18/19).
- Remote push, PR, and post-merge GitHub Actions CI (`CRIT-68`) remain **NOT VERIFIED** until commit/push is authorised.
- Unit-only coverage omits real-PG repository/route lines exercised separately in `npm run test:integration`.
- Manual screen-reader audit, Stage 09 SSRF fetching protections, and production release gates remain deferred.
