# 09 — Final Verification Report

## 1. Automated Verification Summary

All local verification commands were executed on Windows (`win32`) with Node.js `v26.15.1`, npm `11.21.3`, and isolated PostgreSQL `18.6` (`127.0.0.1:55432`).

| Command / Check                                                        | Result                                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                                               | PASS (`391` packages added, `403` audited, `0` vulnerabilities)                                                     |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | PASS (`24/24` unit test files, `211/211` tests, `0` ESLint errors/warnings, `5` workspaces built)                   |
| `npm run test:coverage` (default `5000ms` timeout)                     | 210/211 PASS (`stage06r2.test.tsx:677` timed out at `5195ms` under v8 instrumentation overhead)                     |
| `npx vitest run --coverage --testTimeout=15000`                        | PASS (`24/24` files, `211/211` tests; `All files`: `59.76%` stmts, `56.90%` branch, `63.56%` funcs, `61.61%` lines) |
| `npm run test:integration` (live PostgreSQL `18.6`)                    | PASS (`10/10` files, `59/59` tests, incl. new `apps/api/src/beta-access.integration.test.ts`)                       |
| `npm run test:e2e` (Chromium Playwright + `axe-core`)                  | PASS (`4/4` tests: Stage 03 auth, Stage 06 journeys, Stage 06-R2 session sync, Stage 07 search)                     |
| `npm audit`                                                            | PASS (`0` vulnerabilities)                                                                                          |
| `git diff --check`                                                     | PASS (`EXIT 0`)                                                                                                     |
| `git diff --stat packages/database/migrations/`                        | Empty (migrations `0001`–`0006` untouched byte-for-byte)                                                            |
| `git diff --stat package-lock.json`                                    | Empty (zero new dependencies added)                                                                                 |
| `node scripts/pg-local.mjs status`                                     | `stopped` (`running: false`)                                                                                        |

> Note: `npm run test:e2e` regenerated tracked historical screenshots under `docs/stages/stage-03/screenshots/`, `stage-06/screenshots/`, and `stage-07/screenshots/`; these were restored cleanly with `git checkout --` so no unrelated stage artefacts are altered.

## 2. Targeted Private-Beta Verification

| Verification Drill / Check                                        | Result                                                                                                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Managed-role SQL + migrations `0001`–`0006` (`sr_drill_migrator`) | PASS (`6` migrations applied, zero superuser/`BYPASSRLS`/`CREATEDB`/`CREATEROLE`, `FORCE RLS` on `6/6` tables)                     |
| `pg_dump -Fc` + `pg_restore` drill (PostgreSQL `18.6`)            | PASS (`47,496` bytes, ownership/grants/`FORCE RLS` preserved, `app.pgmigrations` denied `42501`, Bob hidden `0`)                   |
| Standalone API + SPA RSS measurement (`measure-prod-memory.mjs`)  | PASS (baseline `107.9 MB`, after auth `112.5 MB`, peak `116.4 MB`, headroom `395.6 MB` vs `512 MB`, `0` errors)                    |
| Single-origin SPA + strict CSP in Chromium                        | PASS (`0` CSP violations, `0` page errors, `cache-control: no-store` on `/api/*` 404, `.map`/`/docs` `404`, `POST /sign-in` `405`) |
| Production web bundle dev-marker scan (`apps/web/dist/assets`)    | PASS (`0` occurrences of `jsxDEV`, `jsx-dev-runtime`, or `saved-resources`; JS `424.82 kB` / `121.79 kB` gzip)                     |

## 3. Defects Found and Fixed During Verification

1. **Vite 8 `envDir` dev-runtime crash in production builds (`apps/web/vite.config.ts`):** `envDir: repoRoot` read `NODE_ENV=development` from root `.env` during `vite build`, emitting `jsxDEV` and crashing with `M.jsxDEV is not a function`. Fixed by scoping `envDir` to `command === "serve"` only (`envDir: false` during `build`).
2. **Missing `cache-control: no-store` on unknown `/api/*` 404 responses (`apps/api/src/static-web.ts`):** Added explicit `cache-control: no-store` header on `isApiOrOpsPath()` 404 responses.
3. **ESLint `preserve-caught-error` in `scripts/measure-prod-memory.mjs`:** Attached `{ cause: err }` when rethrowing startup timeout errors with captured output.
4. **Invalid SQL syntax in `sql/01-provision-managed-pg-roles.sql`:** Fixed `REVOKE ALL ON DATABASE current_database() FROM PUBLIC` to `REVOKE ALL ON DATABASE "<DB_NAME>" FROM PUBLIC`.
5. **Startup error classification in `apps/api/src/index.ts`:** Added `Invalid production DATABASE_URL:` and `Invalid static web configuration:` prefixes to `isConfigError`.

## 4. Known Non-Blocking Warnings and Unverified Items

- `npm ci` emitted a benign npm notice about `esbuild@0.28.2` postinstall script not covered by `allowScripts` (pre-existing).
- Live Render Free, Neon Free, Brevo Free, and public HTTPS behaviours remain **NOT VERIFIED** until controlled cloud provisioning is authorised by the project owner.
