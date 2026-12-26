# Stage 16 — Verification Report

**Date:** 2026-12-26
**Repository:** `F:\saved-resources` (`feature-testing`, fast-forwarded to approved `origin/main` `d04bae7`)
**Runtime:** Node.js `26.15.1` · PostgreSQL `18.6` (isolated local instance) · Playwright Chromium

## 1. Stage 16-R2 Clean Full Automated Verification Results

| Gate                     | Command                                                 | Result                                                                                                                                              |
| ------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formatting               | `prettier --check .` (via `npm run check`)              | **PASS** — all matched files formatted                                                                                                              |
| Linting                  | `eslint .` (via `npm run check`)                        | **PASS** — 0 errors, 0 warnings                                                                                                                     |
| Type checking            | `npm run typecheck` (5 workspaces, via `npm run check`) | **PASS** — shared, database, api, worker, web                                                                                                       |
| Unit & component tests   | `vitest run` (via `npm run check`)                      | **PASS** — **46/46 files, 345/345 tests** (`74.64s`)                                                                                                |
| Production build         | `npm run build` (5 workspaces, via `npm run check`)     | **PASS** — `vite build` in `1.96s`                                                                                                                  |
| Dependency audit         | `npm audit --audit-level=low`                           | **PASS** — **0 vulnerabilities**                                                                                                                    |
| Bundle leak verification | Scan `apps/web/dist/assets/index-D5QrE1y1.js`           | **PASS** — **0 leaks** (`zod`, `node-pg-migrate`, `@saved-resources/database`, `pg-protocol`, `pg-pool`, `PoolClient`, `withUserTransaction`, etc)  |
| PostgreSQL integration   | `npm run test:integration`                              | **PASS** — **21/21 files, 113/113 tests** (`295.49s`, exit `0`; `stage03r2` `6/6`, `intelligence` `3/3`)                                            |
| Browser E2E (11 tests)   | `npm run test:e2e`                                      | **PASS** — **11/11 tests** (`3.5m`, exit `0`; `auth.spec.ts` `33.4s`, `stage16.spec.ts` `5.5s`)                                                     |
| Retrieval evaluation     | `node scripts/eval-retrieval.mjs`                       | **PASS** — `passed: true`, exit `0`; `0` foreign leaks, `0` IPv6 FP, `keywordOnlyMatched: true`, exact & related R@5/MRR `1.000` (100 & 1,000 rows) |
| Diff hygiene             | `git diff --check` & `git diff --cached --check`        | **PASS** — clean                                                                                                                                    |

## 2. Production Bundle Size (`apps/web`)

| Asset                     | Stage 13.1-R2                  | Stage 16                       | Stage 16-R                     | Delta vs 13.1-R2             |
| ------------------------- | ------------------------------ | ------------------------------ | ------------------------------ | ---------------------------- |
| `index.html`              | `0.72 kB` / `0.43 kB` gzip     | `0.72 kB` / `0.42 kB` gzip     | `0.72 kB` / `0.42 kB` gzip     | `0.00 kB`                    |
| JavaScript (`index-*.js`) | `602.22 kB` / `162.83 kB` gzip | `604.86 kB` / `163.56 kB` gzip | `607.35 kB` / `164.15 kB` gzip | `+5.13 kB` (`+1.32 kB` gzip) |
| CSS (`index-*.css`)       | `53.53 kB` / `10.52 kB` gzip   | `54.52 kB` / `10.75 kB` gzip   | `54.55 kB` / `10.76 kB` gzip   | `+1.02 kB` (`+0.24 kB` gzip) |

## 3. Notes & Honest Disclosures

- **Earlier threshold catch during Stage 16-R:** `eval-retrieval.mjs` initially exited non-zero (`ipv6FalsePositives=1 > 0`) because both IPv6 fixtures shared the word `"Endpoint"` in their titles. Disjoint titles (`"Alpha Telemetry Summary"` vs `"Beta Inventory Ledger"`) resolved the fixture defect and verified threshold enforcement works.
- **CPU contention during monolithic test runs:** No global timeouts were inflated in `playwright.config.ts` or `vitest.integration.config.ts`. Both `stage03r2.integration.test.ts` (`6/6`) and `auth.spec.ts` (`26.8s`) passed cleanly solo with zero product changes.
- **Unmeasured metrics:** Runtime process RSS delta was not separately profiled during Stage 16-R (deferred to Stage 18).
- **Not re-run:** `npm ci`, `npm run test:coverage`, and dev-DB migrations were not re-run because dependencies and migrations `0001`–`0014` remain untouched.
- **Historical screenshots:** Regenerated Stage 03, 06, 07, and 13.1 screenshots were restored via `git checkout --`.
- **Remote CI:** Pending post-approval commit & push.
