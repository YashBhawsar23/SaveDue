# Stage 03 — Final Pre-Commit Corrections, Verification & Approval Preparation

- **Date:** 2026-12-22
- **Repository:** `F:\saved-resources` (`SaveDue` / working identifier `saved-resources`)
- **Branch & Baseline:** `feature-testing` (HEAD `2e70f24`, approved Stage 02 merge; local `main` untouched at `95c2ac6`)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)

---

## 1. Scope & Implemented Pre-Commit Corrections

No broad authentication refactoring, dependency additions, database resets, deployments, or Stage 04 work were performed.

1. **Redirect-validation hardening** ([`auth-validation.ts`](../../../packages/shared/src/auth-validation.ts), [`auth-security.ts`](../../../apps/api/src/auth-security.ts)):
   - `sanitizeReturnPath()`: validates fallback safely (degrades bad fallbacks to `"/app"`), rejects ASCII control characters (`0x00–0x1F`, `0x7F`), backslashes (`\`), leading encoded separators (`/%2f`, `/%5c`, `/%2e`), `%5c`/`%00`, protocol-relative prefixes (`//`), userinfo, and dot-segment normalizations that collapse `parsed.pathname` to `//...` (e.g. `/.//evil.example`, `/a/..//evil.example`). Independently **re-parses** the final normalized string before returning. Preserves legitimate internal paths, query strings, and fragments.
   - `sanitizeAuthCallbackUrl()`: independently validates the final absolute URL's protocol (`http:`/`https:`), origin (`=== appPublicOrigin`), empty userinfo, normalized pathname, and absence of backslashes/control characters; falls back safely to validated `fallbackPath` (or `"/"`).
   - `sanitizeRedirectLocationHeader()`: rejects backslashes, control chars, userinfo (`https://app@evil`), leading encoded separators, and dot-segment protocol-relative bypasses for **both** relative and absolute inputs; verifies post-parse `origin === fallbackOrigin` and membership in `trustedOrigins`.
   - Added unit regression matrix in [`auth-validation.test.ts`](../../../packages/shared/src/auth-validation.test.ts) and [`stage03r2-unit.test.ts`](../../../apps/api/src/stage03r2-unit.test.ts), plus a Fastify dispatch regression test proving an untrusted downstream `Location: /.//evil.invalid/phish` response is rewritten to the safe origin root (`https://app.example.invalid/`) and never forwarded.
2. **Generated Playwright artifact exclusions** ([`.gitignore`](../../../.gitignore), [`.prettierignore`](../../../.prettierignore)):
   - Added `test-results/`, `playwright-report/`, and `playwright/.cache/` while keeping intentionally maintained `docs/stages/stage-03/screenshots/` tracked.
   - Verified `npm run format:check` passes with `test-results/` physically present (`TEST_RESULTS_EXISTS=True`) and `git check-ignore` ignores all three directories.
3. **Browser-context session-renewal & expiry check** ([`tests/e2e/auth.spec.ts`](../../../tests/e2e/auth.spec.ts)):
   - Aged an authenticated browser session in the isolated test DB past `updateAge` (`24h`), reloaded, confirmed `GET /api/me` returned `200` with a `Set-Cookie` header containing `session_token`, confirmed DB `expires_at` extended beyond 5 days, and confirmed a subsequent browser reload remained authenticated using the renewed cookie.
   - In an isolated browser context, aged a session past `SESSION_ABSOLUTE_MAX_SECONDS` (`30d`), reloaded, confirmed redirect to `Sign in`, and confirmed the DB session row was deleted with no usable renewed cookie.

## 2. Honest Evidence & Scope Notes

- **Concurrency & rollback test coverage:** Real PostgreSQL tests cover concurrent compare-and-set password changes, stale hash deletion rejection, revoked session rejection, custom change/delete racing with native `reset-password`, a deterministic `password.verify` barrier aborting in-flight sign-in, and `withTransaction` rollback after an induced failure. They do **not** exhaustively prove every possible PostgreSQL transaction interleaving.
- **Limiter cancellation support:** `AuthWorkLimiter.run(fn, { signal })` supports optional pending-waiter cancellation via `AbortSignal` (unit-tested directly), **but `apps/api/src/app.ts` does not currently wire HTTP request-disconnect cancellation into `authWorkLimiter.run()`**.

## 3. Final Local Verification Results

| Check                                            | Result                                                                                                                                                                                                                                                |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                         | exit `0`, `0` vulnerabilities, `0` `EBADENGINE` warnings (`esbuild@0.28.2` npm 11 `allowScripts` notice unchanged)                                                                                                                                    |
| `npm run check`                                  | exit `0` — `format:check` pass, `lint` (**0 errors, 0 warnings**), `typecheck` (5/5), unit tests **11/11 files (`100/100` tests)**, build (5/5; `apps/web` JS `276.55 kB` / `79.18 kB` gzip)                                                          |
| `npm run test:coverage`                          | Unit-only V8: **49.8% Stmts / 51.03% Branch / 44.78% Funcs / 50.54% Lines** (`password-hash.ts` `94.11%`, `auth-limiter.ts` `88.73%`, `proxy-ip.ts` `87.85%`, `auth-validation.ts` `87.09%`, `config.ts` `85.05%`, `auth-security.ts` `83.53%` Lines) |
| `npm audit`                                      | `found 0 vulnerabilities`                                                                                                                                                                                                                             |
| `npm run db:status` / `db:status:test`           | `0001_foundation_schema`, `0002_protect_foundation_metadata`, `0003_auth_and_user_preferences` applied; `pending: []`                                                                                                                                 |
| `npm run test:integration`                       | **5/5 files, `32/32` tests** (`47.87s`) on live PostgreSQL `18.6`                                                                                                                                                                                     |
| `npm run test:e2e`                               | **1/1 passed** (`21.9s` test / `29.0s` total) in Chromium `1259` via `PW_EXECUTABLE_PATH` (incl. browser renewal, absolute expiry, isolation, responsive checks, axe-core)                                                                            |
| `npm run dev:worker`                             | exit `0` (`worker.smoke_complete`, `processedJobs: 0`)                                                                                                                                                                                                |
| `npm run format:check` (`test-results/` present) | exit `0` — `All matched files use Prettier code style!`                                                                                                                                                                                               |
| `git diff --check`                               | exit `0`                                                                                                                                                                                                                                              |
| Isolated PostgreSQL `18.6`                       | Stopped cleanly (`[pg-local] Stopped isolated PostgreSQL.`)                                                                                                                                                                                           |

## 4. `S3-39` Exception Status, `S3-51` & Zero-Cost Compliance

- **`S3-39` (Better Auth `1.7.31` opaque DB session token storage):** Technically recommended for acceptance by the independent reviewer and **formally accepted by the project owner on 2026-12-22**, including compensating security controls (HMAC-SHA256-signed `HttpOnly`/`SameSite=Lax`/`Secure` cookies, raw unsigned/tampered/Bearer rejection verified returning `401`, canonical route allowlist + `disabledPaths`, safe JSON projections omitting `token`, and least-privilege DB roles) and residual risk (compromise of **both** the database AND `BETTER_AUTH_SECRET` would allow forging cookies). Revisit if upstream Better Auth adds native hashed session-token storage.
- **`S3-51` (Remote GitHub Actions CI):** **NOT VERIFIED** until the pushed `origin/feature-testing` workflow run completes successfully.
- **`NFR-COST-001`:** **₹0 (\$0)/month** preserved (zero new dependencies, zero paid services, zero Redis/SaaS).
- **Not production-ready:** Deferred launch gates remain (same-origin HTTPS, verified `TRUSTED_PROXY_CIDRS`, hosting access-log redaction, zero-cost transactional email provider + SPF/DKIM/DMARC, Stage 08 cleanup trigger, Linux container RSS measurement in Stage 18, live POSIX process-tree CI check, backups, secret rotation, `SECURITY.md` contact email).

## 5. Git Pre-Commit Inspection

- **Branch:** `feature-testing` (HEAD `2e70f24`, matching `origin/main`; local `main` untouched at `95c2ac6`).
- **Migrations:** `0001_foundation_schema.sql` and `0002_protect_foundation_metadata.sql` have **zero diff** against `2e70f24`; `0003_auth_and_user_preferences.sql` is the new Stage 03 migration.
- **Env examples:** `.env.example` and `.env.test.example` verified free of real credentials.
- **Ignored artifacts:** `.env`, `.env.admin`, `.env.migrate`, `.env.test`, `.local/pgdata`, `.local/email-outbox`, `test-results/`, `playwright-report/`, and `playwright/.cache/` confirmed gitignored.
- **Commit/push status:** Authorized by project owner (2026-12-22) to commit (`Complete Stage 03 authentication`) and push exclusively to `origin/feature-testing` for remote CI verification (no merge to `main`, no deployment, no Stage 04).
