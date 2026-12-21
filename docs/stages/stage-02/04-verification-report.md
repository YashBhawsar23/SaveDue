# Stage 02 — Verification Report

- **Date:** 2026-12-21
- **Environment:** Windows 10 (`Microsoft Windows NT 10.0.19045.0`), Node.js `v26.15.1` (`Lithium` LTS), npm `11.21.3`, **PostgreSQL `18.6`** (isolated cluster `.local/pgdata` on `127.0.0.1:55432`)
- **Repository:** `F:\saved-resources`

---

## 1. Automated Verification Summary

| Check                             | Command                    | Exit | Result   | Key Evidence                                                                                                                                                                               |
| --------------------------------- | -------------------------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reproducible install              | `npm ci`                   | `0`  | **PASS** | `376` packages audited, `0` vulnerabilities, `0` `EBADENGINE` warnings, `0` deprecations (informational npm 11 `allowScripts` notice for `esbuild@0.28.2`).                                |
| Formatting                        | `npm run format:check`     | `0`  | **PASS** | All matched files use Prettier style.                                                                                                                                                      |
| Linting                           | `npm run lint`             | `0`  | **PASS** | Zero errors, zero warnings.                                                                                                                                                                |
| Type checking                     | `npm run typecheck`        | `0`  | **PASS** | Passed across all 5 workspaces (`shared`, `database`, `api`, `web`, `worker`).                                                                                                             |
| Unit & launcher tests             | `npm run test`             | `0`  | **PASS** | **`6/6` files, `46/46` tests** (`shared`: 9, `database`: 7, `api`: 11, `worker`: 4, `web`: 3, `scripts`: 12).                                                                              |
| Real PostgreSQL integration tests | `npm run test:integration` | `0`  | **PASS** | **`2/2` files, `12/12` tests** (`database.integration.test.ts`: 10, `api.integration.test.ts`: 2) against live PostgreSQL `18.6`.                                                          |
| Coverage (unit suite only)        | `npm run test:coverage`    | `0`  | **PASS** | `58.00%` stmts / `59.04%` lines overall (`apps/api/src`: `94.23%` stmts / `96%` lines; `packages/database/src` runtime modules are covered by `test:integration`, not unit-only coverage). |
| Production build                  | `npm run build`            | `0`  | **PASS** | All 5 workspaces built. `apps/web` after `NODE_ENV` guard fix: `224.59 kB` (`69.63 kB` gzip).                                                                                              |
| Full check pipeline               | `npm run check`            | `0`  | **PASS** | All 5 non-mutating gates passed.                                                                                                                                                           |
| Dependency audit                  | `npm audit`                | `0`  | **PASS** | `found 0 vulnerabilities`.                                                                                                                                                                 |

## 2. Real PostgreSQL 18.6 Verification Evidence

- **Isolated cluster:** `npm run db:local:start` initialised `.local/pgdata` (`scram-sha-256`, data page checksums enabled) on `127.0.0.1:55432`; `npm run db:local:stop` stopped cleanly without touching system service on `5432`.
- **Bootstrap:** `npm run db:bootstrap-roles` created `saved_resources_migrator`, `saved_resources_app`, `saved_resources_dev`, and `saved_resources_test`, revoked `public` privileges, and applied least-privilege defaults.
- **Migrations:**
  - Fresh `npm run db:status`: `{"applied":[],"pending":["0001_foundation_schema"]}`.
  - `npm run db:migrate`: applied `["0001_foundation_schema"]` (URL redacted: `postgresql://[REDACTED]@127.0.0.1:55432/saved_resources_dev`).
  - Post-apply `npm run db:status`: `{"applied":["0001_foundation_schema"],"pending":[]}`.
  - Idempotent re-run: `No migrations to run!`, `{"applied":[]}`.
  - Disposable schema tests verified: initial status, **advisory-locked concurrency** (second racing run rejected with `Another migration is already running`), **transactional failure rollback** (failed migration not marked applied), and **controlled 1-step `down` rollback**.
- **Transactions:** Verified commit, rollback on error, post-release wrapper guard, and recovery on subsequent transaction.
- **Least-privilege role enforcement:** Verified as actual `saved_resources_app` role (`rolsuper: false`, `rolcreatedb: false`, `rolcreaterole: false`, `rolbypassrls: false`). `SELECT` on `app.foundation_metadata` succeeded; `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE`, `CREATE ROLE`, and `CREATE DATABASE` all rejected with SQLSTATE **`42501`**.
- **Connection edge cases:** Verified pool reuse (`pg_backend_pid()` matched), invalid credentials rejected without password leak, RFC 5737 (`192.0.2.1`) timeout handling, and idempotent pool closure.

## 3. Live API + PostgreSQL + OpenAPI Smoke Check

- `GET http://127.0.0.1:3001/health` → **`200`** `{"status":"ok","service":"api"}`
- `GET http://127.0.0.1:3001/ready` → **`200`** `{"status":"ready","service":"api"}`
- `GET http://127.0.0.1:3001/openapi.json` → **`200`**, OpenAPI **`3.0.3`**, paths **`/health,/ready`** (zero secrets/URLs)
- `GET http://127.0.0.1:3001/docs/` → **`200`** (Swagger UI served; disabled by default in `production`)
- Web bundle boundary check: `HAS_DB_URL=False`, `HAS_ZOD=False`, `HAS_PGMIG=False`.

## 4. Verification Limitations

- **Remote GitHub Actions CI execution:** **NOT VERIFIED** (Stage 02 changes have not been committed or pushed yet).
- **Live POSIX process-tree test:** **NOT VERIFIED** locally on Windows (ready for `ubuntu-latest` CI).
- **Automated `axe-core` audit:** **NOT VERIFIED** (deferred to Stage 06).
- **Integration coverage merge:** `npm run test:coverage` measures unit tests only (`58%` overall); real PostgreSQL paths are verified via `npm run test:integration` (`12/12` passed) rather than merged into the unit coverage report.
