# Stage 20 — Functional Acceptance Report

## Automated Regression Suite Results (2026-12-30)

Verified from a clean frontend build state (`apps/web/dist` removed before unit tests):

| Check                                       | Command / Method                               | Result                                                                                                                             |
| ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Clean-build check                           | `Test-Path apps\web\dist`                      | `False` before `vitest run`                                                                                                        |
| Prettier (Stage 20 modified files)          | `npx prettier --check --end-of-line auto ...`  | Passed _(Windows CRLF checkout note)_                                                                                              |
| ESLint                                      | `npm run lint`                                 | Passed (`0` errors)                                                                                                                |
| TypeScript typecheck                        | `npm run typecheck`                            | Passed (all 5 workspaces)                                                                                                          |
| Unit & component tests (no `apps/web/dist`) | `npx vitest run --maxWorkers=2`                | **68 / 68 files, 509 / 509 tests passed** (`264.53s`) _(vs 69/510 prior: `-2` deleted legal tests, `+1` new not-found regression)_ |
| PostgreSQL integration tests                | `npm run test:integration` + `stage03r2` rerun | **24 / 24 files, 130 / 130 tests passed** _(23/24 in `task-15001`, `stage03r2` 6/6 in `36.65s` in `task-15021` after CPU load)_    |
| Production build & CI bundle-leak check     | `npm run build` + inline CI leak verification  | Passed (`{"entry":"index-B43NzEvl.js","bytes":334506,"ownerChunk":"OwnerDashboardPage-DqtPtT7Q.js","totalChunks":31}`)             |
| Synthetic encrypted backup & restore drill  | `node scripts/db-backup-verify.mjs`            | **`ok: true`** (see `08-backup-recovery-and-rollback-verification.md`)                                                             |
| Playwright E2E + axe suite                  | `npm run test:e2e`                             | **17 / 17 tests passed** (`5.8m`)                                                                                                  |
| Dependency security audit                   | `npm audit --audit-level=low`                  | **`found 0 vulnerabilities`**                                                                                                      |
| Whitespace / patch hygiene                  | `git diff --check`                             | Passed (exit `0`)                                                                                                                  |

## Stage 20 Functional Change Verified

Removal of deferred public legal/contact pages (`/privacy`, `/terms`, `/contact`):

- `apps/web/src/pages/LegalPages.tsx` deleted.
- `apps/web/src/stage19.test.tsx` deleted (covered only removed legal pages).
- Routes, lazy imports, page titles, and footer links removed from `App.tsx`, `Layout.tsx`, and `HomeFooter.tsx`.
- `scripts/measure-prod-memory.mjs` updated from `/privacy` to `/sign-in`.
- `apps/web/src/quick-save.test.tsx` updated to remove `/privacy` route check.
- `apps/web/src/App.test.tsx` gained a focused regression test asserting zero footer links and `Page not found` rendering for `/privacy`, `/terms`, and `/contact`.
- Zero remaining stray references verified via `git grep` across `apps/`, `tests/`, and `scripts/measure-prod-memory.mjs`.

## Local Environment Resource Note

During full parallel execution of `task-15001`, `apps/api/src/stage03r2.integration.test.ts` (`DEADLOCK-FIX`, heavy OWASP `scrypt` hashing) exceeded its `20s` timeout because total integration duration spiked to `552s` (~2× normal `265s`) under Windows CPU load. Running `stage03r2.integration.test.ts` isolated in `task-15021` passed **6 / 6** (`DEADLOCK-FIX` in `18.1s`) with zero code or timeout changes.
