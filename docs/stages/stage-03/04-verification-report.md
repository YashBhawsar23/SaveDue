# Stage 03 — Verification Report

- **Date:** 2026-12-21
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL **`18.6`** (isolated `.local/pgdata` on `127.0.0.1:55432`)

## 1. Execution Summary

| Category                    | Command / Check                                                        | Exit | Result                                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quality gates               | `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | `0`  | All 5 workspaces green (`0` lint errors; `2` non-blocking fast-refresh warnings)                                                                                                                              |
| Unit tests (mocked/process) | `npm run test` (`vitest run`)                                          | `0`  | **`9/9` files, `81/81` tests** (`database` 16, `safety` 13, `dev` 12, `api` 11, `auth-security` 7, `shared` 9, `auth-validation` 5, `worker` 4, `web` 4)                                                      |
| Unit coverage (V8)          | `npm run test:coverage`                                                | `0`  | **`40.57%` Stmts / `40.49%` Branch / `36.13%` Funcs / `40.87%` Lines** (unit-only; DB/auth/E2E paths verified below)                                                                                          |
| Audit                       | `npm audit`                                                            | `0`  | **`found 0 vulnerabilities`**                                                                                                                                                                                 |
| Migrations                  | `db:migrate`, `db:status`, `db:migrate:test`, `db:status:test`         | `0`  | `0001`, `0002`, `0003` applied on both dev & test DBs; `pending: []`                                                                                                                                          |
| Live PG `18.6` integration  | `npm run test:integration`                                             | `0`  | **`3/3` files, `22/22` tests** (`database.integration` 12, `auth.integration` 7, `api.integration` 3)                                                                                                         |
| Real browser E2E + axe      | `npx playwright test` (cached Chromium `1259`)                         | `0`  | **`1/1` full journey (`14.2s` test / `21.1s` total)**; `0` overflow across `320`/`390`/`768`/`1440`; `0` serious/critical axe violations; `0` `localStorage`/`sessionStorage` keys; `7` sanitized screenshots |
| Dev isolation check         | Direct runtime role query on `saved_resources_dev`                     | `0`  | `{"stage_version":"stage-03","dev_users_count":0,"pgmig_sel":false,"meta_upd":false,"prefs_force_rls":true}`                                                                                                  |
| `scrypt` benchmark          | `better-auth` `hashPassword`/`verifyPassword`                          | `0`  | `hashMs: 130`, `verifyMs: 128`, `rssMb: 35`, `heapUsedMb: 6`                                                                                                                                                  |
| Web bundle boundary         | String scan of `apps/web/dist/assets/*.js`                             | `0`  | `BETTER_AUTH_SECRET`, `DATABASE_URL`, `ADMIN_DATABASE_URL`, `DATABASE_MIGRATION_URL`, `saved_resources_app`, `kysely`, `better-auth`, `scryptAsync` all `False`                                               |
| Worker smoke                | `npm run dev:worker`                                                   | `0`  | `worker.smoke_complete`, `processedJobs: 0`                                                                                                                                                                   |
| Cluster shutdown            | `npm run db:local:stop`                                                | `0`  | Isolated PostgreSQL stopped cleanly                                                                                                                                                                           |

## 2. Verification Classification

- **Implemented & locally verified (unit/process):** `81/81` unit tests across 9 files.
- **Verified on real PostgreSQL `18.6`:** `22/22` integration tests across 3 files, migration `0003` on dev & test DBs, `FORCE ROW LEVEL SECURITY` + zero pool leakage, least-privilege denials.
- **Browser-verified (Chromium `1259` + `@axe-core/playwright`):** All core auth/account flows, 2-context revocation, responsive widths (`320`/`390`/`768`/`1440`), and 7 sanitized screenshots.
- **Not independently verified:** Remote GitHub Actions CI run for Stage 03 (pending authorised push), live Linux POSIX process-tree run, manual screen-reader audit.
- **Deferred production requirements:** Real production transactional email provider & sender-domain DNS verification (Stage 12/19), HTTPS hosting & managed DB provisioning (Stage 19), automated backup/restore drill (Stage 19), `SECURITY.md` disclosure email (pre-Stage 20).

> Note: A full re-run of `npm run format && npm run check` after our final `rate-limit.ts` / `auth.ts` / `auth.spec.ts` edits is recorded in Section 3 before archive creation.
