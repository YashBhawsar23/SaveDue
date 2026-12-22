# Stage 03-R2 — Final Targeted Authentication Security Corrections and Reverification

- **Date:** 2026-12-22
- **Repository:** `F:\saved-resources` (`SaveDue` / working identifier `saved-resources`)
- **Branch & Baseline:** `feature-testing` (HEAD `2e70f24`, Stage 02 merge; Stage 03/03-R/03-R2 changes remain uncommitted pending authorisation)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)

---

## 1. Executive Summary

Stage 03-R2 resolved both independently reproduced defects (`FIX-S3R2-01` limiter queue-handoff race and `FIX-S3R2-02` non-authoritative proxy trust), replaced the withdrawn Stage 03-R password-hashing equivalence claim with an explicit OWASP Password Storage Cheat Sheet `scrypt` 32 MiB baseline (`N=32768, r=8, p=3, dkLen=64`) with backward-compatible legacy verification and compare-and-set rehash upgrades (`FIX-S3R2-03`), fixed truthful 5xx response projections, downstream response-header allowlisting, raw wire-URL canonical route enforcement, email-outage enumeration parity on password reset, and stale in-flight sign-in session abortion (`FIX-S3R2-04`).

All verification suites passed locally against live PostgreSQL `18.6` and Chromium `1259`: `11/11` unit files (`99/99` tests), `5/5` integration files (`32/32` tests), `1/1` Playwright E2E + axe-core test, `0` ESLint errors/warnings, `0` npm audit vulnerabilities, and `0` forbidden strings in the web bundle.

## 2. Pre-Fix Reproduction of Confirmed Defects

Executed verbatim against the pre-fix Stage 03-R build before making Stage 03-R2 changes:

- **`FIX-S3R2-01` (`AuthWorkLimiter(1, 1)` microtask handoff race):**
  - `PRE_FIX_LIMITER_STATS: {"active":0,"queued":0,"maxConcurrency":1,"maxQueue":1,"rejectedCount":0,"peakActive":2}`
  - `PRE_FIX_LIMITER_EVENTS: ["A:start","C:start","B:start"]` (newly arriving microtask `C` stole the slot from queued `B`, executing concurrently with `peakActive: 2`).
- **`FIX-S3R2-02` (`getTrustedClientIp` honoring CIDRs when `AUTH_TRUST_PROXY=false`):**
  - `PRE_FIX_PROXY_TRUST_FALSE_WITH_CIDR: {"AUTH_TRUST_PROXY":false,"parsedCidrsCount":1,"resolvedIp":"198.51.100.42"}` (retained CIDR allowed spoofed `X-Forwarded-For` to override socket IP).

## 3. Root Causes & Implemented Corrections

| Item                                                                                                         | Root Cause                                                                                                                                                                                                                                                      | Correction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`FIX-S3R2-01`** Limiter queue handoff race (`apps/api/src/auth-limiter.ts`)                                | `finally` decremented `active` before resuming the queued waiter, letting a microtask arrival steal the slot and push `active > maxConcurrency`.                                                                                                                | Atomic direct slot ownership transfer: releasing task transfers its occupied slot to the next non-cancelled waiter **without** decrementing `active`; fast path checks `active < maxConcurrency && queue.length === 0`; per-execution `released` guard; optional `AbortSignal` removes pending waiters cleanly while keeping active non-cancellable work slotted until settlement.                                                                                                                      |
| **`FIX-S3R2-02`** Proxy-trust configuration (`config.ts`, `auth-security.ts`)                                | `config.ts` parsed CIDRs when `AUTH_TRUST_PROXY=false` and only checked raw string emptiness; `getTrustedClientIp` ignored `config.AUTH_TRUST_PROXY`.                                                                                                           | `config.ts` requires `parsedCidrs.length >= 1` when `AUTH_TRUST_PROXY=true` (rejecting empty/whitespace/separator-only values) and zeroes `TRUSTED_PROXY_CIDRS: []` when `AUTH_TRUST_PROXY=false`. `getTrustedClientIp` explicitly checks `!config.AUTH_TRUST_PROXY` as defense-in-depth. `app.ts` additionally strips `forwarded`, `true-client-ip`, and `cf-connecting-ip`.                                                                                                                           |
| **`FIX-S3R2-03`** Password hashing baseline (`apps/api/src/password-hash.ts`, `auth.ts`, `accounts-repo.ts`) | Earlier Stage 03-R note compared Better Auth's default (`N=16384, r=16, p=1`) to `N=32768, r=8, p=1`, omitting OWASP's `p=3` requirement at 32 MiB.                                                                                                             | Withdrew prior comparison. Adopted explicit OWASP Password Storage Cheat Sheet 32 MiB `scrypt` (`N=32768, r=8, p=3, dkLen=64`) stored as `scrypt$n=32768,r=8,p=3$<saltHex>$<keyHex>` across Better Auth (`emailAndPassword.password`) and custom account routes. Legacy Better Auth `1.7.31` hashes (`<saltHex>:<keyHex>`) verify cleanly and upgrade via compare-and-set (`rehashCredentialPasswordIfMatches`) on successful sign-in.                                                                  |
| **`FIX-S3R2-04`** Races, dispatch & truthful responses (`auth.ts`, `auth-security.ts`, `app.ts`)             | `projectSafeAuthResponse` fell through to `{ status: true }` on 5xx; downstream response headers copied broadly; `signInEmail` did not recheck password hash before creating session; `sendResetPassword` threw on email outage; `app.inject` normalized `/./`. | Return truthful sanitized `500`/`503` error objects; restrict forwarded downstream headers to `set-cookie`, `content-type`, `retry-after`, and origin-validated `location`; strip `callbackURL` from `/sign-in/email`; check raw wire `request.raw.url` in `matchCanonicalAuthRoute`; add `signInVerificationStorage` + `session.create.before` + post-insert CAS guard to abort stale in-flight sign-ins; catch `sendResetPassword` email errors to preserve identical `200` responses during outages. |

## 4. Final Password Hashing Decision & OWASP Alignment

- **Reference:** Official OWASP Password Storage Cheat Sheet (`scrypt` 32 MiB configuration: `N=2^15 (32768), r=8, p=3`).
- **Measured single-hash cost (Node `v26.15.1`, Windows):**
  - Better Auth default `N=16384, r=16, p=1`: `132 ms` (~32 MiB, **not** aligned with OWASP `p=3`).
  - Selected OWASP `N=32768, r=8, p=3`: `354 ms` (~32 MiB, **aligned**).
  - Alternative OWASP `N=16384, r=8, p=5`: `290 ms` (~16 MiB).
- **Compatibility:** Existing legacy hashes remain valid and upgrade transparently via CAS (`rehashCredentialPasswordIfMatches`). Hostile/unallowlisted parameter strings are rejected without invoking `scrypt`.
- **Single-limiter guarantee:** `password-hash.ts` never acquires `authWorkLimiter` internally; callers acquire once per operation (`POST /api/account/password` releases verify before hashing; optional legacy rehash runs strictly after the outer sign-in slot releases), eliminating nested deadlock risk.

## 5. Full API Memory, CPU, Latency & Overload Benchmark

Executed locally with Fastify + Better Auth + OWASP `scrypt(N=32768, r=8, p=3, dkLen=64)` + live isolated PostgreSQL `18.6` (`AuthWorkLimiter(2, 4)`):

```json
{
  "healthStatus": 200,
  "readyStatus": 200,
  "scryptParams": "N=32768,r=8,p=3,dkLen=64",
  "configuredConcurrency": 2,
  "configuredQueue": 4,
  "totalRequests": 10,
  "succeeded200": 6,
  "overloaded503": 4,
  "otherStatuses": [],
  "totalMs": 1728,
  "latencyMsP50": 784,
  "latencyMsP95": 1728,
  "latencyMsMax": 1728,
  "cpuUserMs": 2469,
  "cpuSystemMs": 141,
  "startRssMb": 96,
  "peakRssMb": 172,
  "endRssMb": 108,
  "peakActive": 2,
  "rejectedCount": 4,
  "activeAfter": 0,
  "queuedAfter": 0,
  "recoveryStatus": 200
}
```

> **Note:** Local Windows RSS measurements (`172 MB` peak, `108 MB` end) stay well within the `~512 MB` target, but do **not** guarantee identical memory overhead on a Linux free-tier container. Re-measurement on the target host remains a Stage 18 prerequisite.

## 6. Post-Correction Verification Evidence

- **`npm ci`:** exit `0`, `0` vulnerabilities, `0` `EBADENGINE` warnings (`esbuild@0.28.2` npm 11 `allowScripts` notice unchanged).
- **`npm run check`:** exit `0` — `format:check` pass, `lint` (**0 errors, 0 warnings**), `typecheck` (5/5 workspaces), unit tests **11/11 files (`99/99` tests)** pass, production build (5/5 workspaces; `apps/web` JS `276.02 kB` / `79.07 kB` gzip).
- **`npm run test:coverage`:** unit-only V8 coverage **46.79% Stmts / 46.9% Branch / 43.47% Funcs / 47.55% Lines** (`password-hash.ts` `94.11%`, `auth-limiter.ts` `88.73%`, `proxy-ip.ts` `87.85%`, `config.ts` `85.05%`, `auth-security.ts` `84.84%` Lines).
- **`npm audit`:** `found 0 vulnerabilities`.
- **`db:status` / `db:status:test`:** `0001_foundation_schema`, `0002_protect_foundation_metadata`, `0003_auth_and_user_preferences` applied; `pending: []` (migrations `0001`–`0003` unchanged).
- **`npm run test:integration` (real PostgreSQL `18.6`):** **5/5 files, `32/32` tests** (`48.07s`):
  - `auth.integration.test.ts` (`7`), `stage03r.integration.test.ts` (`5`), `stage03r2.integration.test.ts` (`5`), `database.integration.test.ts` (`12`), `api.integration.test.ts` (`3`).
  - Covers `FIX-S3R2-02` XFF rate-limit defense, `FIX-S3R2-03` legacy hash verify + CAS upgrade, `FIX-S3R2-04` deterministic barrier in-flight sign-in abort, custom password-change/delete races vs native reset, induced transaction rollback, verification JWT re-registration (old fails / new succeeds), password-reset email outage parity (`known === unknown` `200`), tampered/expired token rejection, session persistence across API restart, and raw wire-level HTTP route denial (`//`, `%2f`, trailing slash, `/get-session`, `405`).
- **`npm run test:e2e` (Chromium `1259` via `PW_EXECUTABLE_PATH` + `@axe-core/playwright`):** **`1/1` passed** (`19.5s` test / `26.3s` total).
- **`npm run dev:worker`:** exit `0` (`worker.smoke_complete`, `processedJobs: 0`).
- **Web bundle boundary check:** `WEB_BUNDLE_SECRET_HITS=0`.
- **`git diff --check`:** exit `0`. Isolated PostgreSQL `18.6` stopped cleanly.
- **Unverified items:** Remote GitHub Actions CI (`S3-51`, push not yet authorised), Linux container memory benchmark (Stage 18), live POSIX process-tree test on Linux CI, and production release gates (HTTPS, verified proxy CIDRs, hosting access-log redaction, transactional email provider + DNS, Stage 08 cleanup trigger, backups, secret rotation, `SECURITY.md` contact).

## 7. `S3-39` Exception Status & Zero-Cost Compliance

- **`S3-39` (Better Auth `1.7.31` opaque DB session token storage):** Verified regression tests continue to reject raw unsigned DB tokens, tampered HMAC cookies, raw Bearer tokens, and revoked sessions. Technically recommended for acceptance by the independent reviewer; **awaiting final project-owner sign-off**. Residual risk: disclosure of **both** the database AND `BETTER_AUTH_SECRET` would allow forging cookies.
- **`NFR-COST-001`:** **₹0 (\$0)/month** recurring expenditure preserved. Zero new packages added in Stage 03-R2.

## 8. Updated Traceability, Git State & Manual Owner Actions

- Updated [`05-requirements-traceability.md`](05-requirements-traceability.md), [`06-known-issues-and-decisions.md`](06-known-issues-and-decisions.md), [`authentication.md`](../../architecture/authentication.md), [`ADR-0008`](../../decisions/0008-authentication-strategy.md), and [`threat-model.md`](../../security/threat-model.md).
- **Traceability totals (`S3-01`–`S3-55`):** `53 PASS · 1 PARTIAL (S3-39) · 0 FAIL · 1 NOT VERIFIED (S3-51 remote CI)`.
- **Git status:** Branch `feature-testing` (HEAD `2e70f24`, uncommitted Stage 03/03-R/03-R2 changes; local `main` untouched at `95c2ac6`). No commit, push, merge, deployment, or Stage 04 work performed.
- **Manual owner actions:** Confirm final acceptance of the documented `S3-39` exception and authorise committing/pushing `feature-testing` when ready to run remote CI (`S3-51`).
- **Recommendation:** **READY FOR INDEPENDENT STAGE 03-R2 REVIEW** (not yet marked production-ready or independently approved).
