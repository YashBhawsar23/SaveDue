# Stage 07 — Verification Report (Updated for Stage 07-R2)

## 1. Summary of Executed Verification

| Check                           | Command / Scope                                       | Result                                                                                                   |
| ------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Targeted history-scope tests    | `vitest run stage07.test.tsx -t "Stage 07-R2..."`     | PASS (exit `0`) — **6/6 tests** (reproduced 4/4 failures pre-fix)                                        |
| Formatting                      | `npm run format:check` (`npm run check`)              | PASS — all matched files use Prettier code style                                                         |
| Lint                            | `npm run lint` (`npm run check`)                      | PASS — 0 errors, 0 warnings                                                                              |
| Typecheck                       | `npm run typecheck` (5/5 workspaces, `npm run check`) | PASS                                                                                                     |
| Unit & component tests          | `vitest run` (`npm run check`)                        | PASS (exit `0`) — **23/23 files, 202/202 tests**                                                         |
| Production build                | `npm run build` (5/5 workspaces, `npm run check`)     | PASS                                                                                                     |
| Coverage (prior Stage 07-R run) | `npx vitest run --coverage --testTimeout=15000`       | PASS — 23/23 files, 196/196 tests (not repeated; only `router.tsx` + 6 tests added in R2)                |
| Dependency audit                | `npm audit`                                           | PASS (exit `0`) — 0 vulnerabilities                                                                      |
| Worker smoke lifecycle          | `npm run dev:worker` (Stage 07-R)                     | PASS — `worker.stopped`, `status: "completed"`                                                           |
| Migrations & status             | `npm run db:status`, `npm run db:status:test` (S07-R) | PASS — `0001`–`0006` applied, `pending: []`                                                              |
| PostgreSQL integration tests    | `npm run test:integration`                            | PASS (exit `0`) — **9/9 files, 57/57 tests**                                                             |
| Playwright E2E                  | `npm run test:e2e`                                    | PASS (exit `0`) — **4/4 tests** (`auth` 23.3s, `stage06` 27.5s + 7.5s R2, `stage07` 17.9s)               |
| Expanded synthetic benchmark    | `node scripts/benchmark-search.mjs` (Stage 07-R)      | PASS — 20-term repo p50 `266.32 ms` (4.0× speedup), 0 errors (not repeated; zero DB/query changes in R2) |
| Whitespace / diff hygiene       | `git diff --check`                                    | PASS (exit `0`)                                                                                          |
| Stage 03 & Stage 06 screenshots | `git checkout -- docs/stages/stage-03                 | 06/screenshots/`                                                                                         | Restored clean |
| Migrations `0001`–`0005`        | `git diff --stat packages/database/migrations/`       | Unchanged byte-for-byte                                                                                  |
| Local PostgreSQL shutdown       | `node scripts/pg-local.mjs status`                    | Stopped cleanly                                                                                          |
| Remote GitHub Actions (`S7-65`) | Pending commit & push                                 | **NOT VERIFIED**                                                                                         |

## 2. Final Web Production Bundle Sizes

- `dist/index.html`: `0.70 kB` (`0.40 kB` gzip)
- `dist/assets/index-jFVX0f9l.css`: `30.80 kB` (`6.63 kB` gzip)
- `dist/assets/index-ZpPpv_y3.js`: `484.96 kB` (`129.40 kB` gzip)

## 3. Stage 07-R2 Dirty-Navigation History Scope Fix

See [13-final-navigation-privacy-correction.md](./13-final-navigation-privacy-correction.md) for the pre-fix reproduction, exact `PendingPopState` scope-preservation fix in `apps/web/src/router.tsx`, and targeted regression test results.
