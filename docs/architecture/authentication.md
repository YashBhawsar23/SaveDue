# Authentication, Account Lifecycle & Data Isolation Architecture

> **Status:** Stage 03-R2 implemented and verified locally (ready for independent final review). Not yet deployed for public use.
> **Budget Constraint:** ₹0 (\$0) per month — self-hosted Better Auth (`1.7.31`, MIT) inside PostgreSQL with zero Redis or paid auth SaaS (`NFR-COST-001`).

---

## 1. Component Overview

- **Auth engine:** `better-auth@1.7.31` configured in [`apps/api/src/auth.ts`](../../apps/api/src/auth.ts), sharing the single existing `pg.Pool` via `kysely` `PostgresDialect` targeting schema `app` (compatible with both local PostgreSQL and pooled managed providers like Neon Free).
- **HTTP boundary:** Mounted at `/api/auth/*` inside [`apps/api/src/app.ts`](../../apps/api/src/app.ts) behind the default-deny canonical route & method allowlist (`matchCanonicalAuthRoute` evaluated against raw wire `request.raw.url`), strict `Origin`/`Referer` CSRF validation, authoritative CIDR-verified proxy trust (`AUTH_TRUST_PROXY=false` always ignores configured CIDRs and forwarding headers; Fastify `trustProxy: false`), trusted-origin URL construction (never trusting spoofed `Host` / `X-Forwarded-Host`), explicit downstream response-header allowlist (`set-cookie`, `content-type`, `retry-after`, origin-validated `location`), endpoint-specific safe JSON projections (truthful 5xx error bodies, never `{ status: true }`), duplicate-registration masking, and `disabledPaths` defense-in-depth.
- **Self-scoped API routes:** Zod-validated, OpenAPI-documented Fastify endpoints (`GET/PATCH /api/me`, `GET /api/sessions`, `DELETE /api/sessions/:sessionId`, `POST /api/sessions/revoke-others`, `POST /api/account/password`, `POST /api/account/delete`).
- **Frontend (`apps/web`):** Zero-extra-dependency React 19 History API router, server-derived `AuthProvider` context (zero `localStorage` / `sessionStorage` auth secrets), accessible screens for all 13 routes.
- **Email transport:** Provider-independent `AuthEmailAdapter` (`local-outbox` in dev → `.local/email-outbox/`, `memory` in automated tests, **fail-closed** in `production`).

---

## 2. Core Lifecycle Sequences

1. **Registration:** `POST /api/auth/sign-up/email` → Origin check → IP rate limit (`app.rate_limits`) → display name/email/password policy (10–128 chars via shared `MIN_PASSWORD_LENGTH` / `MAX_PASSWORD_LENGTH`, local curated weak/common blocklist) → atomic `AuthWorkLimiter` slot (`maxConcurrency=2`, `maxQueue=4`, `503 AUTH_BUSY`) → password hashed via [`apps/api/src/password-hash.ts`](../../apps/api/src/password-hash.ts) (`scrypt` OWASP 32 MiB baseline: `N=32768, r=8, p=3, dkLen=64`, versioned format `scrypt$n=32768,r=8,p=3$<salt>$<key>`) → inserts `app.users` (unique normalized `lower(email)` index) + `app.accounts` + `app.user_preferences` (UTC, RLS-protected) → dispatches verification email (24h HS256 JWT containing `userId`) → returns identical generic `200` for both new and duplicate emails (zero enumeration).
2. **Email verification:** `GET /api/auth/verify-email?token=...&callbackURL=...` → validates HS256 JWT (bound to `userId` so old-instance links cannot verify re-registered accounts) + expiry + sanitises `callbackURL` strictly to internal path on `APP_PUBLIC_ORIGIN` → marks `email_verified = true` → redirects to `/verify-email?verified=true`. `autoSignInAfterVerification: false` prevents replay from issuing a session.
3. **Sign-in & Sign-out:** `POST /api/auth/sign-in/email` → Origin check → IP + account rate limits (before `scrypt`) → `callbackURL` stripped → atomic `AuthWorkLimiter` slot → verifies verified email + `scrypt` password (supports backward-compatible legacy Better Auth `N=16384, r=16, p=1` hashes with transparent compare-and-set upgrade on success) → `signInVerificationStorage` + `session.create.before` + post-insert CAS guard abort stale in-flight sign-ins if credentials changed concurrently → creates PostgreSQL row in `app.sessions` → returns HMAC-SHA256-signed `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookie (`token` stripped from JSON body). `POST /api/auth/sign-out` deletes server session row and clears cookie.
4. **Password recovery:** `POST /api/auth/request-password-reset` → Origin check → IP + account rate limits → identical generic `200` for known/unknown emails (even during email adapter outage) → stores SHA-256 hashed identifier (`storeIdentifier: "hashed"`) in `app.verifications` (30 min TTL) → `POST /api/auth/reset-password` enforces password policy → atomic `AuthWorkLimiter` slot → consumes token atomically (`withVerificationConsumeLock` + DB delete) → updates password hash (OWASP `N=32768, r=8, p=3`) → deletes all sessions & outstanding reset tokens → **no** auto sign-in.
5. **Authenticated password change:** `POST /api/account/password` → Origin check → verified session → rate limit → verifies current password via `scrypt` under `AuthWorkLimiter` → enforces new password policy → atomically updates password hash using deterministic lock ordering (`users` → `accounts` → `sessions FOR UPDATE`) + compare-and-set hash & session revalidation (`changeCredentialPasswordTransactionally`), deletes outstanding reset tokens, revokes all other sessions, and sends post-commit `password_changed` email (returning `200 { status: "ok", notificationSent: false }` on email outage).
6. **Permanent account deletion:** `POST /api/account/delete` → Origin check → verified session → rate limit → requires `confirmation: "DELETE"` + valid `currentPassword` → `deleteUserAccountTransactionally()` sets transaction-local `app.current_user_id` and deletes `user_preferences`, `verifications`, `sessions`, `accounts`, and `users` atomically → clears cookies. Future Stage 04+ user-owned tables must use `ON DELETE CASCADE` referencing `app.users(id)` (or participate explicitly in this transaction).

---

## 3. Trust Boundaries, Permissions & PostgreSQL RLS

- **Authentication-library tables (`app.users`, `app.accounts`, `app.sessions`, `app.verifications`, `app.rate_limits`):** Owned by migration role (`saved_resources_migrator` / `saved_resources_test_migrator`); explicit `SELECT, INSERT, UPDATE, DELETE` grants only to runtime roles. Session-dependent RLS is **not** applied here because login, registration, email verification, password reset, and rate limiting require unauthenticated lookups.
- **Application table RLS (`app.user_preferences`):** `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with default-deny `SELECT/INSERT/UPDATE/DELETE` policies matching `NULLIF(current_setting('app.current_user_id', true), '')`. Accessed via `withUserTransaction(pool, userId, fn)` using parameterized `set_config('app.current_user_id', $1, true)` (transaction-local, cleared automatically on `COMMIT`/`ROLLBACK`). Explicit `WHERE user_id = $1` filters are retained alongside RLS.
- **Note on RLS scope:** Transaction-local RLS protects against accidental unscoped queries and pooled-connection leakage; it is not a substitute for preventing arbitrary SQL execution under the runtime role.
- **Protected metadata:** `app.pgmigrations` remains inaccessible to runtime roles; `app.foundation_metadata` remains `SELECT`-only (`stage_version = 'stage-03'`).

---

## 4. Session Policy & Token Storage Reality

| Setting                                                    | Default                         | Notes                                                               |
| ---------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------- |
| Sliding expiry (`SESSION_EXPIRES_IN_SECONDS`)              | `604800` (7 days)               | Renewed at most once per `updateAge` (24h).                         |
| Absolute maximum lifetime (`SESSION_ABSOLUTE_MAX_SECONDS`) | `2592000` (30 days)             | Enforced in `requireVerifiedAuth`; cannot be extended indefinitely. |
| Fresh age (`SESSION_FRESH_AGE_SECONDS`)                    | `3600` (1 hour)                 | Passed to Better Auth.                                              |
| Cookie cache                                               | **Disabled** (`enabled: false`) | Ensures revoked sessions lose access immediately.                   |
| Verification TTL / Reset TTL                               | `24h` / `30m`                   | Configurable via env.                                               |

- **Password reset tokens:** SHA-256 + base64url hashed in `app.verifications.identifier` (`storeIdentifier: "hashed"`).
- **Email verification tokens:** Stateless HS256 JWTs signed with `BETTER_AUTH_SECRET`; `autoSignInAfterVerification: false`.
- **Session tokens (`S3-39` documented exception):** `better-auth@1.7.31` stores opaque random tokens in `app.sessions.token` (`TEXT UNIQUE`) and HMAC-SHA256-signs the browser cookie with `BETTER_AUTH_SECRET`. There is no native hashed-session-token DB column option in `1.7.31`. Compensating controls: HMAC-signed cookies, raw unsigned DB token / tampered signature / Bearer rejection (verified live), canonical allowlist + `disabledPaths`, safe JSON projections omitting `token`, safe `/api/sessions` projection omitting `token`, and least-privilege DB role separation. **Status:** technically recommended for acceptance by the independent reviewer; awaiting final project-owner sign-off.
- **Session renewal:** `requireVerifiedAuth` calls `auth.api.getSession({ headers, returnHeaders: true })` and forwards renewal `Set-Cookie` headers only when the session is valid, within absolute lifetime, and email-verified.

---

## 5. Rate Limiting & Local Email Outbox

- Durable PostgreSQL-backed rate limiting inside `app.rate_limits` using SHA-256 hashed keys (`buildRateLimitKey`) so raw emails and IPs are not stored unnecessarily in rate-limit keys.
- Concurrency-safe atomic upsert (`VALUES ($1, $2, 1, $3)` with `randomUUID()` `id` and `ON CONFLICT (key) DO UPDATE`).
- Local development email inspection (never exposed via HTTP):
  - `node scripts/inspect-outbox.mjs` (metadata only)
  - `node scripts/inspect-outbox.mjs --links` (includes sensitive action links for local testing)
  - `node scripts/inspect-outbox.mjs --clear` (deletes outbox files)
- **Production release gate (Stage 12/19):** Configure a verified zero-cost transactional email adapter (e.g. Resend free tier after sender-domain DNS verification: SPF/DKIM/DMARC), HTTPS origin, `AUTH_TRUST_PROXY` matching deployment topology, scheduled expired-session/rate-limit cleanup, and secret-rotation runbook.

---

## 6. Password Policy Revision (2026-12-29)

- **Single source of truth:** `MIN_PASSWORD_LENGTH = 10` and `MAX_PASSWORD_LENGTH = 128` in [`packages/shared/src/auth-validation.ts`](../../packages/shared/src/auth-validation.ts), imported directly by `newPasswordSchema`, Better Auth (`apps/api/src/auth.ts`), custom `/api/auth/sign-up/email` and `/api/auth/reset-password` guards, `/api/account/password`, and all frontend new-password forms.
- **Standards note:** Reducing the minimum from `15` to `10` characters without MFA is an **explicit owner-approved departure** from the 15-character single-factor recommendation in NIST SP 800-63B-4; SaveDue does not claim compliance with that length recommendation.
- **No complexity rules, no MFA, unchanged hashing:** Passphrases and spaces remain allowed; `scrypt` (`N=32768, r=8, p=3, dkLen=64`) and Unicode/whitespace handling are unchanged. Existing longer passwords continue to authenticate without forced resets.
- **Blocklist limitation:** `COMMON_WEAK_PASSWORDS` is a curated local set (covering common numeric sequences, keyboard/alphabet runs, predictable phrases, and obvious SaveDue-specific choices, including 10–14 character passwords; matched strictly as complete trimmed/lowercased strings with zero external calls / zero-cost). It is **not** comprehensive breached-password screening and is not applied during sign-in or current-password verification.
