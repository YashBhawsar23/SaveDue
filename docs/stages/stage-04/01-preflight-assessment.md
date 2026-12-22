# Stage 04 — Preflight Assessment

- **Date:** 2026-12-22
- **Product / Repo:** SaveDue (`saved-resources`, `F:\saved-resources`, https://github.com/YashBhawsar23/SaveDue)
- **Branch:** `feature-testing` (HEAD `907c302`, matching `origin/feature-testing`)
- **Approved `main` baseline:** `2804644` (Stage 03 merge commit; contains `907c302` — `Fix credential mutation concurrency`)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)
- **Budget Constraint:** `NFR-COST-001` — **₹0 (\$0) per month** mandatory across all services, libraries, and tests.

## 1. Repository & Git Verification

- `git fetch origin` confirmed `origin/main` advanced to `2804644` containing both Stage 03 merge and `907c302`.
- Working tree clean on `feature-testing`; `main` untouched.
- No `AGENTS.md` file present at repository root.
- Existing workspaces verified: `apps/web`, `apps/api`, `apps/worker`, `packages/shared`, `packages/database`.
- Migrations `0001_foundation_schema.sql`, `0002_protect_foundation_metadata.sql`, and `0003_auth_and_user_preferences.sql` present and preserved intact.

## 2. Baseline Verification Results (Pre-Implementation)

| Check                              | Result                                                                                                                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --version` / `npm --version` | `v26.15.1` / `11.21.3`                                                                                                                                                                         |
| `npm ci`                           | exit `0`, `0` vulnerabilities, `0` `EBADENGINE` warnings (`esbuild@0.28.2` npm 11 `allowScripts` notice unchanged)                                                                             |
| `npm run check`                    | exit `0` — `format:check` pass, `lint` (`0` errors, `0` warnings), `typecheck` (5/5), unit tests **`11/11` files (`101/101` tests)**, build (5/5; `apps/web` JS `276.55 kB` / `79.18 kB` gzip) |
| `npm audit`                        | `found 0 vulnerabilities`                                                                                                                                                                      |

## 3. Existing Architecture Alignment

- **Auth & isolation:** Reuse `requireVerifiedAuth`, `enforceOriginCheck`, `applyAuthSecurityHeaders`, `withUserTransaction` (`set_config('app.current_user_id', $1, true)`), and `FORCE ROW LEVEL SECURITY` pattern from `app.user_preferences`.
- **Credential-mutation lock compatibility:** Stage 03 remediation `907c302` holds `pg_advisory_xact_lock` → `app.users FOR UPDATE` → `app.accounts` → `app.sessions` → `app.verifications`. Stage 04 resource creation acquires `app.users FOR UPDATE` before quota count & insert (never acquiring any credential lock afterwards), preventing resurrection during account deletion without lock cycles.
- **Rate limiting & logging:** Reuse `checkAndIncrementRateLimit` (`app.rate_limits`) and allowlisted `sanitizeRequestPathForLog` (`packages/shared/src/logging.ts`).
- **Hard-coded `stage-03` readiness references found:** `packages/database/src/health.ts:125`, `packages/database/src/database.test.ts` (lines `186`, `245`, `313`), and `packages/database/src/database.integration.test.ts:217`. (Historical `0003_auth_and_user_preferences.sql:135` remains unchanged.)

## 4. Pre-Existing Limitations Carried Forward

- `S3-39`: Better Auth `1.7.31` opaque DB session token exception (formally accepted by project owner on 2026-12-22 with compensating controls and residual risks).
- `AuthWorkLimiter`: supports optional `AbortSignal` for pending waiters; HTTP request-disconnect cancellation not wired in `app.ts`.
- `esbuild@0.28.2` npm 11 `allowScripts` notice (non-blocking).
- Production release gates deferred (HTTPS, verified `TRUSTED_PROXY_CIDRS`, hosting log redaction, zero-cost transactional email + DNS, Linux container RSS benchmark in Stage 18, backups, secret rotation, `SECURITY.md` contact email).
- No blockers identified; proceeding immediately to Stage 04 implementation.
