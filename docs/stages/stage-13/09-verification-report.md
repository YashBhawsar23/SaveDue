# Stage 13 — Verification Report

## 1. Local Verification Summary

All local verification gates passed against Node.js 26.15.1 and isolated PostgreSQL 18.6 (`127.0.0.1:55432`):

| Gate                            | Command / Scope                                                                                             | Result                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Formatting                      | `npx prettier --check .`                                                                                    | **PASS** (re-verified after final doc & script edits)                                             |
| Linting                         | `eslint .` + targeted check after `AppShell.tsx` fix                                                        | **PASS** (`0` errors, `0` warnings)                                                               |
| Type checking                   | `npm run typecheck` (all workspaces) + `@saved-resources/web` after `AppShell.tsx` fix                      | **PASS**                                                                                          |
| Unit & component tests          | `vitest run` (full)                                                                                         | **PASS** (`43/43` files, `318/318` tests)                                                         |
| Web tests (post-a11y fix)       | `npx vitest run --project web`                                                                              | **PASS** (`11/11` files, `75/75` tests)                                                           |
| Coverage (v8, `--maxWorkers=1`) | `npx vitest run --coverage --maxWorkers=1`                                                                  | **PASS** (`52.62%` stmts, `45.53%` branch, `54.64%` funcs, `54.48%` lines; `dashboard.ts` `100%`) |
| Production build                | `npm run build` + web rebuild post-a11y fix                                                                 | **PASS** (`index-*.css` `34.00 kB` / `7.08 kB` gzip; `index-*.js` `537.17 kB` / `145.44 kB` gzip) |
| Dependency audit                | `npm audit --audit-level=low`                                                                               | **PASS** (`0` vulnerabilities)                                                                    |
| Web bundle leak scan            | `apps/web/dist` secret/server-identifier scan                                                               | **PASS** (`WEB_BUNDLE_LEAK_CHECK=CLEAN`)                                                          |
| Migration status                | `npm run db:status` & `npm run db:status:test`                                                              | **PASS** (`0001`–`0014` applied, `pending: []`)                                                   |
| Targeted PG repeats             | `apps/api/src/dashboard.integration.test.ts` × 3                                                            | **PASS** (`2/2` × 3; `sqlDataCount === 5`)                                                        |
| Full PG integration suite       | `npm run test:integration`                                                                                  | **PASS** (`20/20` files, `109/109` tests)                                                         |
| Benchmark                       | `s13-bench.mjs` (`100` & `1,000` resources)                                                                 | **PASS** (`5` SQL queries, `~16.3 KiB`, `p50` `25.66 ms` at 1,000)                                |
| Playwright E2E + axe            | All 9 specs across `auth`, `stage06` (×2), `stage07`, `stage09`, `stage10`, `stage11`, `stage12`, `stage13` | **PASS** (`9/9` green; `stage12` & `stage13` re-run post-`AppShell` fix)                          |
| Migrations integrity            | `git diff --stat -- packages/database/migrations/`                                                          | **PASS** (empty — `0001`–`0014` untouched)                                                        |

## 2. Issues Found & Resolved During Verification

1. **ESLint `no-useless-assignment` (`packages/database/src/dashboard-repo.ts`):** Removed redundant `released` boolean inside `withConsistentReadOnlyUserTx`.
2. **TypeScript argument mismatch (`apps/web/src/pages/DashboardPage.tsx`):** Updated `remindersApi.complete` call to pass `{ reminderId, expectedVersion }`.
3. **Unit test imports & post-sign-in landing assertions:** Replaced `@testing-library/user-event` with `fireEvent` and added `cleanup()` / scoped section queries in `apps/web/src/stage13.test.tsx`; updated `stage06r`, `stage06r2`, `stage06r3`, and `stage07` web tests to reflect `/app/dashboard` default landing while preserving all Library isolation assertions.
4. **Integration test fixture constraints (`apps/api/src/dashboard.integration.test.ts`):** Added `extracted_at` / `completed_at` values matching `chk_res_ext_extracted_ts`, cleared auto-queued extraction rows from `POST /api/resources` before seeding controlled processing counts, and updated `upcomingReminders` from `4` to `3` (reflecting Stage 11's auto-cancel on marking item 2 `completed`).
5. **E2E harness fixes:** Updated `tests/e2e/stage07.spec.ts` history offset (`go(-4)` → `go(-5)`) for the extra Dashboard → Library step; added API/web server spawn & cleanup and verified `migPool` acquisition in `tests/e2e/stage13.spec.ts`.
6. **WCAG 2.1 SC 2.5.3 `label-content-name-mismatch` (`apps/web/src/components/layout/AppShell.tsx`):** Caught by `dashboard-populated-desktop` axe scan; removed mismatched `aria-label` in favour of visible count + `sr-only` `" unread"`, updated `tests/e2e/stage12.spec.ts`, and re-verified both `stage12` and `stage13` E2E specs plus `web` unit tests and bundle build.

## 4. Stage 13-R Final Verification (Node.js 26.15.1, PostgreSQL 18.6)

All six independent-review findings (`FIX-S13R-01`–`FIX-S13R-06`) were remediated and re-verified against the final tree (see [13-independent-review-remediation.md](13-independent-review-remediation.md)):

- `npm run check`: **PASS** (`43/43` files, `324/324` tests, `0` lint errors/warnings, typecheck & production build green)
- `npx vitest run --coverage --maxWorkers=1`: **PASS** (`53.65%` stmts, `47.24%` branch, `56.49%` funcs, `55.57%` lines; `dashboard-api.ts` `100%` lines/funcs, `91.08%` branch; `transactions.ts` `92.45%` lines, `100%` funcs)
- `npm audit --audit-level=low`: **PASS** (`0` vulnerabilities)
- Web bundle leak scan: **PASS** (`WEB_BUNDLE_LEAK_CHECK=CLEAN`)
- Web bundle: `index-*.js` `541.78 kB` raw (`146.86 kB` gzip), `index-*.css` `34.08 kB` raw (`7.10 kB` gzip)
- `dashboard.integration.test.ts` × 5 consecutive repeats: **PASS** (`5/5` runs, `3/3` tests each)
- `s13-bench.mjs`: `5` SQL queries, `16,853` bytes, `p50` `39.98 ms` / `p95` `63.04 ms`, `71.6 MB` RSS at 1,000 resources (`processingActive: 0` confirming orphaned rows excluded)
- `npm run test:integration`: **PASS** (`20/20` files, `110/110` tests, `244.51s`)
- `npm run test:e2e`: **PASS** (`9/9` specs, `2.8m`)
- `git diff --stat -- packages/database/migrations/`: empty (`0001`–`0014` untouched)
- Remote CI: pending approval and push.

## 5. Stage 13-R2 Final Verification (Node.js 26.15.1, PostgreSQL 18.6)

The final three targeted corrections (Unicode code-point validation, notification cache invalidation on archive/restore, and originating session-generation error handling) were verified against the final tree (see [14-final-validation-and-cache-corrections.md](14-final-validation-and-cache-corrections.md)):

- Focused suites (`dashboard.test.ts` `3/3`, `stage13.test.tsx` `13/13`): **PASS** (`2/2` files, `16/16` tests)
- `stage06r2.test.tsx`: **PASS** (`11/11` tests)
- `npm run check`: **PASS** (`43/43` files, `328/328` tests, `0` lint errors/warnings, typecheck & build green)
- `npm audit --audit-level=low`: **PASS** (`0` vulnerabilities)
- Web bundle: `index-*.js` `542.54 kB` raw (`147.12 kB` gzip), `index-*.css` `34.08 kB` raw (`7.10 kB` gzip)
- `npm run test:integration`: **PASS** (`20/20` files, `110/110` tests, `248.87s`)
- `npm run test:e2e`: **PASS** (`9/9` specs, `2.9m`, incl. `stage13.spec.ts` `15.1s`)
- `git diff --stat -- packages/database/migrations/`: empty (`0001`–`0014` untouched)
- Remote CI: pending approval and push.
