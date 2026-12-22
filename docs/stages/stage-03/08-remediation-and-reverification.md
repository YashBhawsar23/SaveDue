# Stage 03-R — Authentication Security Remediation, Hardening and Reverification

- **Date:** 2026-12-22
- **Repository:** `F:\saved-resources` (`SaveDue` / working identifier `saved-resources`)
- **Branch & Baseline:** `feature-testing` (HEAD `2e70f24`, Stage 02 merge; local `main` noted read-only at `95c2ac6`, remote `origin/main` at `2e70f24`, remote `origin/feature-testing` at `d0707e6`; Stage 03/03-R changes remain uncommitted pending approval)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)

---

## 1. Executive Summary

All five mandatory Stage 03-R security findings (`FIX-S3R-01` through `FIX-S3R-05`), session-renewal header propagation, `S3-39` signed-cookie/raw-token security verification, deleted-account re-registration verification JWT isolation, post-commit notification failure handling, and the two Fast Refresh ESLint warnings have been resolved and verified locally against real PostgreSQL `18.6` and Chromium `1259`.

## 2–4. Original Findings, Root Causes & Confirmed vs. Potential Scope

| Finding                                                            | Classification            | Root Cause                                                                                                                                                         | Remediation                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FIX-S3R-01** Secret leakage in request logs & BA logger          | **Confirmed**             | `stripUrlQuery()` kept path tokens (`/api/auth/reset-password/<token>`); Better Auth logger passed sliced arbitrary message text.                                  | Added allowlist `sanitizeRequestPathForLog()` in `packages/shared/src/logging.ts` (dynamic tokens templated, unknown paths collapsed to `/[redacted]`); added `classifyBetterAuthEvent()` in `apps/api/src/auth.ts` mapping strictly to static event codes; redacted `res.headers.location` & `x-sr-client-ip`.                                                                                                                                       |
| **FIX-S3R-02** Stale password verification & mutation races        | **Confirmed**             | `POST /api/account/password` and `POST /api/account/delete` checked password outside the final transaction; post-commit email failure could fail committed change. | Upgraded both repo functions in `packages/database/src/accounts-repo.ts` with deterministic locking (`users` → `accounts` → `sessions FOR UPDATE`), compare-and-set password hash verification, and in-transaction session validity checks returning `session_invalid` / `password_stale` / `account_missing`. Wrapped post-commit `password_changed` email in `try/catch` returning `200 { status: "ok", notificationSent: false }` on email outage. |
| **FIX-S3R-03** Broad wildcard auth dispatch                        | **Confirmed**             | `/api/auth/*` forwarded to Better Auth after blocklist check instead of a canonical default-deny allowlist.                                                        | Added `matchCanonicalAuthRoute()` (exact 8 permitted `METHOD + path` entries, `405` wrong method, `404` default-deny, rejects `//`, `\`, trailing slash, `.` / `..`, `%2f`/`%5c`/`%2e`/`%00`, malformed escapes) and `projectSafeAuthResponse()` explicit JSON projections.                                                                                                                                                                           |
| **FIX-S3R-04** Proxy trust & spoofable XFF                         | **Confirmed**             | `AUTH_TRUST_PROXY=true` trusted leftmost `X-Forwarded-For` entry.                                                                                                  | Added `apps/api/src/proxy-ip.ts` (`normalizeIpAddress`, `parseTrustedProxyCidr`, right-to-left `resolveTrustedClientIp`). Forbids `0.0.0.0/0`, `::/0`, and `AUTH_TRUST_PROXY=true` with empty `TRUSTED_PROXY_CIDRS`; strips untrusted headers and injects single validated `x-sr-client-ip` into Better Auth; set Fastify `trustProxy: false`.                                                                                                        |
| **FIX-S3R-05** Unbounded expensive `scrypt` work & prod rate limit | **Confirmed (hardening)** | No concurrency cap/queue bound for ~32 MiB/hash `scrypt`; prod allowed `AUTH_RATE_LIMIT_ENABLED=false`.                                                            | Added `AuthWorkLimiter` (`apps/api/src/auth-limiter.ts`, defaults `maxConcurrency=2`, `maxQueue=4`, `503 AUTH_BUSY` + `Retry-After: 2`, guaranteed slot release). Forbidden `AUTH_RATE_LIMIT_ENABLED=false` in `production`.                                                                                                                                                                                                                          |

## 5. Files Changed in Stage 03-R

- **Added:** `apps/api/src/auth-limiter.ts`, `apps/api/src/proxy-ip.ts`, `apps/api/src/stage03r-security.test.ts`, `apps/api/src/stage03r.integration.test.ts`, `apps/web/src/auth-hooks.ts`, `apps/web/src/router-hooks.ts`, `docs/stages/stage-03/08-remediation-and-reverification.md`
- **Modified:** `packages/shared/src/logging.ts`, `packages/shared/src/auth.ts`, `packages/database/src/accounts-repo.ts`, `packages/database/src/index.ts`, `apps/api/src/config.ts`, `apps/api/src/auth.ts`, `apps/api/src/auth-security.ts`, `apps/api/src/app.ts`, `apps/api/src/api.test.ts`, `apps/web/src/auth-context.tsx`, `apps/web/src/router.tsx`, `apps/web/src/App.tsx`, `apps/web/src/components/Layout.tsx`, `apps/web/src/pages/PublicPages.tsx`, `apps/web/src/pages/AccountPages.tsx`, `.env.example`, traceability & known-issues docs.

## 6. Architectural Decisions & OWASP Password Storage Alignment

- Retained `better-auth@1.7.31` + `kysely@0.29.10` + single shared `pg.Pool` (`NFR-COST-001` preserved; zero new packages added in Stage 03-R).
- **OWASP `scrypt` verification:** Better Auth uses `scrypt(N=16384, r=16, p=1, dkLen=64)`, random 16-byte salt, constant-time compare, NFKC normalization (no truncation). Memory/work cost `128 × 16384 × 16 = 32 MiB`, equivalent in memory/CPU product to `N=32768, r=8, p=1`.

## 7–15. Verification Evidence

- **`npm run check` (exit `0`):** `format:check`, `lint` (**`0` errors, `0` warnings**), `typecheck` (5 workspaces), **`10/10` unit files (`89/89` tests)**, `build` (5 workspaces; `apps/web` JS `276.02 kB` / `79.07 kB` gzip).
- **Unit coverage (`npm run test:coverage`):** `44.75%` Stmts / `44.77%` Branch / `40.92%` Funcs / `45.39%` Lines (`auth-limiter.ts` `93.33%`, `proxy-ip.ts` `87.85%` Lines, `config.ts` `83.52%`, `auth-security.ts` `76.57%` Lines). Real-PG repos/auth paths are exercised by `npm run test:integration`.
- **`npm audit`:** `found 0 vulnerabilities`.
- **Migrations (`db:status` / `db:status:test`):** `0001`, `0002`, `0003` applied on both DBs; `pending: []` (zero modifications to `0001`/`0002`/`0003`).
- **Live PostgreSQL `18.6` integration (`npm run test:integration`):** **`4/4` files, `27/27` tests** (`auth.integration` 7, `stage03r.integration` 5, `database.integration` 12, `api.integration` 3):
  - **`S3-39` raw token tests:** legitimate signed cookie `200`; raw DB `app.sessions.token` unsigned cookie `401`; tampered HMAC signature `401`; `Authorization: Bearer <raw>` `401`.
  - **Session renewal & absolute expiry:** renewal `Set-Cookie` forwarded via `returnHeaders: true` when past `updateAge`; session past `SESSION_ABSOLUTE_MAX_SECONDS` returns `401 SESSION_EXPIRED`, deleted from DB, cookie cleared (no renewal cookie forwarded).
  - **Email verification JWT cross-instance isolation:** JWT from deleted Account 1 **cannot** verify newly registered Account 2 using the same email (`email_verified` remains `false`).
  - **Concurrency (`FIX-S3R-02`):** concurrent CAS password changes yield strictly `1 ok` + `1 password_stale`; stale hash deletion rejected & account preserved; revoked session rejected for both password change and deletion.
  - **Post-commit email failure:** password change returns `200 { status: "ok", notificationSent: false }`; old password `401`, new password `200`.
- **Log sanitization (`FIX-S3R-01`):** Canary test across reset path token, query token, session cookie, bearer header, DB URL, and nested `cause` confirmed zero canary leaks in Pino output; reset path logged as `/api/auth/reset-password/:token`.
- **Concurrent `scrypt` + `AuthWorkLimiter(2, 4)` benchmark (Node `v26.15.1`, Windows):**
  `{"totalRequests":8,"succeeded":6,"overloaded":2,"totalMs":435,"startRssMb":35,"peakRssMb":100,"endRssMb":36,"peakActive":2,"recovered":true}` — stays well inside the `~512 MB` free-tier envelope with clean post-overload recovery.
- **Playwright E2E + `@axe-core/playwright` (`chromium-1259`):** `1/1` passed (`14.1s` test / `22.3s` total).
- **Worker smoke (`npm run dev:worker`):** exit `0`. **`git diff --check`:** `0`. Isolated PG `18.6` stopped cleanly.

## 16. Updated Traceability & Zero-Cost Compliance

- `NFR-COST-001` preserved: **₹0 (\$0) per month**; zero new dependencies added; zero Redis/SaaS/prod browser tooling.
- See updated [`05-requirements-traceability.md`](05-requirements-traceability.md) (`53 PASS · 1 PARTIAL [S3-39 documented exception] · 0 FAIL · 1 NOT VERIFIED [S3-51 remote CI]`).

## 17–19. Remaining Production Release Gates & Manual Owner Actions

- **Production release gates (deferred to Stage 08 / 12 / 19 / 20):** same-origin HTTPS routing, verified `TRUSTED_PROXY_CIDRS` matching actual hosting ingress, hosting/reverse-proxy access-log redaction of `/api/auth/reset-password/*` & query strings, transactional email provider + SPF/DKIM/DMARC verification, scheduled cleanup invoking `cleanupExpiredAuthRecords` / `cleanupExpiredRateLimits`, backup/restore drills, secret rotation runbook, `SECURITY.md` disclosure contact, and enforced zero-cost quotas.
- **Remote GitHub Actions CI (`S3-51`):** Not yet run remotely (push not authorised).
- **Manual owner actions:** Review/accept documented `S3-39` exception (`app.sessions.token` opaque + HMAC-signed cookie in `better-auth@1.7.31`). No local manual setup required.

## 20. Git Status & Stage Readiness

- **Branch:** `feature-testing` (HEAD `2e70f24`, uncommitted Stage 03 + 03-R changes; local `main` remains at `95c2ac6`, remote `origin/main` at `2e70f24`). No commit, merge, push, deployment, or Stage 04 work performed.
- **Review archive:** `F:\saved-resources-stage-03-r-review.zip` (details reported in handover summary).
- **Recommendation:** **READY FOR INDEPENDENT STAGE 03-R REVIEW** (not yet marked production-ready or independently approved).
