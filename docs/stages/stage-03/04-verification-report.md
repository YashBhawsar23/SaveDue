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

## 3. CI #6 Navigation Colour-Contrast Fix (Commit after `1fc4305`)

- **Confirmed root cause (transient transition interpolation, not persistent contrast):** In `apps/web/src/components/Layout.tsx`, `navLinkClass()` was the sole `transition-colors` usage in `apps/web/src/`. During client-side navigation between inactive (`text-slate-700` on white header) and active (`bg-slate-900 text-white`), Tailwind's `transition-colors` interpolated foreground and background colours simultaneously, producing a transient midpoint frame reported by axe-core in CI #6 (`#8993a1` on `#91959e`, `1.03:1` < `4.5:1`). Both resting states already exceed WCAG AA (`~17.85:1` active, `~10.3:1` inactive).
- **Changed files:**
  - `apps/web/src/components/Layout.tsx`: replaced `transition-colors` with `transition-none` on `navLinkClass()` (covers all public and authenticated primary navigation links consistently: `Sign in`, `Create account`, `Account`, `Profile`, `Password`, `Sessions`).
  - `apps/web/src/App.test.tsx`: added unit regression test asserting `transition-none` (and absence of `transition-colors`) plus active/inactive classes on primary navigation links; added `cleanup()` in `afterEach`.
  - `tests/e2e/auth.spec.ts`: added immediate computed `transitionDuration === "0s"` assertions on primary navigation links and immediate axe-core scans after `Sign in` ↔ `Create account` switches and on authenticated account home (all existing axe tags, severity thresholds, and lifecycle assertions preserved).
  - `docs/stages/stage-03/04-verification-report.md`: recorded this correction and local verification results.
- **Before vs. after:** Previously, clicking a primary nav link temporarily interpolated foreground and background colours through an unreadable `1.03:1` midpoint; now, active/inactive colour changes happen instantaneously (`transition-duration: 0s`) with high contrast on every frame.
- **Local verification results (post-fix):**
  - `npm run check`: exit `0` — `format:check` pass, `lint` (`0` errors, `0` warnings), `typecheck` (5/5), unit tests **`11/11` files (`101/101` tests)**, build (5/5).
  - `npm run test:integration`: exit `0` — **`5/5` files, `32/32` tests** (`48.12s`) on live PostgreSQL `18.6`.
  - `npm run test:e2e` (Pass 1): exit `0` — **`1/1` passed** (`23.5s` test / `31.6s` total) in Chromium `1259`.
  - `npx playwright test` (Pass 2, repeat timing-sensitivity check): exit `0` — **`1/1` passed** (`22.5s` test / `28.9s` total).
  - `npm audit`: `found 0 vulnerabilities`.
  - `npm run format:check` & `git diff --check`: exit `0`.
  - Isolated PostgreSQL `18.6` stopped cleanly.
- **Remaining remote CI requirement:** Linux GitHub Actions workflow execution on the pushed `origin/feature-testing` commit remains unverified until remote CI completes.

## 4. Pull-Request CI Deadlock Fix (`40P01` — Commit after `48a4bdd`)

- **Confirmed root cause (`SQLSTATE 40P01`):** Incompatible row-lock acquisition order between Better Auth `1.7.31`'s native `resetCredentialPassword` transaction and custom account mutation transactions:
  - Better Auth native `POST /api/auth/reset-password`: `verifications` (`DELETE` reset token) → `sessions` (`DELETE`) → `accounts` (`UPDATE` password) (plus separate post-commit `onPasswordReset` pool query deleting remaining reset tokens).
  - Custom `deleteUserAccountTransactionally` / `changeCredentialPasswordTransactionally`: `users` (`FOR UPDATE`) → `accounts` (`FOR UPDATE`) → `sessions` (`FOR UPDATE`) → `verifications` (`DELETE`).
  - Live PostgreSQL `18.6` reproduction confirmed: `{"tx1_deleteUser":"ok","tx2_resetPassword":{"code":"40P01","message":"deadlock detected"}}`. When PostgreSQL selects the deletion transaction as deadlock victim, `/api/account/delete` returned an unhandled HTTP `500`.
- **Implemented correction (zero new dependencies, multi-instance safe, migrations `0001`–`0003` untouched):**
  - Added `acquireUserCredentialLock(tx, userId)` in `packages/database/src/accounts-repo.ts`: executes `SET LOCAL lock_timeout = '5000ms'` and `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))` (`saved_resources:cred:${userId}`) as the first step inside every credential mutation transaction (automatically released on `COMMIT`/`ROLLBACK`).
  - Added `hashResetTokenIdentifier()`, `findResetVerificationOwner()`, and `resetCredentialPasswordTransactionally()` enforcing the exact canonical lock order (`advisory lock` → `users FOR UPDATE` → `accounts FOR UPDATE` → `sessions FOR UPDATE` → `verifications DELETE`), consuming the single-use reset token, deleting all remaining reset tokens, revoking all sessions, and updating the password hash in **one** transaction (eliminating the separate `onPasswordReset` pool query and preventing recreation of deleted accounts).
  - Wired `POST /api/auth/reset-password` in `apps/api/src/app.ts` to perform lookup + OWASP `scrypt` hashing outside locks (`AuthWorkLimiter`), then execute `resetCredentialPasswordTransactionally()`. Exported the new helpers from `packages/database/src/index.ts`.
- **Valid concurrency outcomes:**
  - _Delete wins:_ account and dependent rows removed (`200`); subsequent reset returns `400` and cannot recreate the account or affect a re-registered account with the same email.
  - _Reset wins:_ new password stored (`200`), all sessions revoked, old password fails (`401`), stale deletion returns `401`/`409` and preserves the account.
  - _Change vs. reset:_ serialized strictly per user; stale credential/token rejected with `400`/`401`/`409`; old password fails.
- **Regression & stress verification (`apps/api/src/stage03r2.integration.test.ts`):**
  - Added `DEADLOCK-FIX` test covering deterministic delete-wins ordering, deterministic reset-wins ordering + token replay denial, 6× concurrent HTTP delete-vs-reset stress iterations per run, mid-deletion failure rollback verifying ALL tables (`users`, `accounts`, `sessions`, `verifications`) remain intact + `pg_locks` advisory lock count `0` + subsequent recovery, and unaffected user availability.
  - `npm run check`: exit `0` — `format:check` pass, `lint` (`0` errors, `0` warnings), `typecheck` (5/5), unit tests **`11/11` files (`101/101` tests)**, build (5/5).
  - `npm run test:integration` (Pass 1): **`5/5` files, `33/33` tests** (`55.71s`) on PostgreSQL `18.6`.
  - Targeted `stage03r2.integration.test.ts` Pass 2 & Pass 3: **`6/6` passed** each (`23.40s`, `23.72s`) — **18/18** HTTP delete-vs-reset concurrent races across 3 runs with zero `40P01` and zero HTTP `500`.
  - `npm run test:e2e`: **`1/1` passed** (`22.5s` test / `29.2s` total) in Chromium `1259`.
  - `npm audit`: `found 0 vulnerabilities`. `npm run format:check` & `git diff --check`: exit `0`. Isolated PostgreSQL `18.6` stopped cleanly.
- **Remaining limitations:** Both push-triggered and pull-request-triggered remote GitHub Actions workflows on the new commit must complete successfully before merging into `main`. Direct `auth.api.resetPassword` programmatic calls outside HTTP `POST /api/auth/reset-password` still use Better Auth's native transaction.
