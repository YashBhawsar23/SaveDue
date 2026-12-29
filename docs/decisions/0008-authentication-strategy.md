# ADR-0008: Authentication Strategy

- **Status:** Accepted (Stage 03-R2 verified locally; ready for independent final review)
- **Date:** 2026-12-22

## Context

Stage 03 requires self-hosted, multi-user authentication (registration, email verification, login/logout with server-side revocation, password recovery, authenticated password change, safe session management, profile/timezone preferences, permanent account deletion, CSRF/origin defenses, durable rate limiting, and strict data isolation) within the mandatory **₹0 (\$0) per month** zero-cost constraint (`NFR-COST-001`).

## Installed Version & Verified Evaluation

- **Package:** `better-auth@1.7.31` (MIT license, zero `EBADENGINE` warnings on Node.js `26.15.1`, `0` audit vulnerabilities) + `kysely@0.29.10` (`PostgresDialect` targeting schema `app`).
- **Node.js & Fastify ESM:** Works cleanly with Fastify `5.12.10`, `fromNodeHeaders`, `getSetCookie()` array forwarding, and explicit trusted-origin URL construction.
- **Database integration:** Reuses the single existing `pg.Pool` (zero extra pool overhead for ~512 MB RAM / Neon Free connection ceilings). Maps cleanly to `app.users`, `app.sessions`, `app.accounts`, `app.verifications`, and `app.rate_limits` via `modelName` and `fields`.
- **Password hashing (updated in Stage 03-R2):** Configured via Better Auth's supported `emailAndPassword.password: { hash, verify }` hook pointing at [`apps/api/src/password-hash.ts`](../../apps/api/src/password-hash.ts), shared identically by Better Auth and custom account endpoints:
  - **Current baseline:** `scrypt` matching the official OWASP Password Storage Cheat Sheet 32 MiB configuration: **`N=32768 (2^15), r=8 (1024 bytes), p=3, dkLen=64`** (~32 MiB working memory, random 16-byte salt, NFKC normalization, constant-time compare, stored as `scrypt$n=32768,r=8,p=3$<saltHex>$<keyHex>`).
  - **Correction note:** Earlier Stage 03-R notes compared Better Auth's default (`N=16384, r=16, p=1`) to `N=32768, r=8, p=1`; that comparison is withdrawn because OWASP's 32 MiB `scrypt` baseline specifies `p=3`.
  - **Backward compatibility:** Legacy Better Auth `1.7.31` hashes (`<saltHex>:<keyHex>`, `N=16384, r=16, p=1`) remain verifiable and transparently upgrade via compare-and-set (`rehashCredentialPasswordIfMatches`) on successful sign-in.
  - **Full API local benchmark (Node `v26.15.1`, Windows, Fastify + Better Auth + PG `18.6`, `AuthWorkLimiter(2, 4)`):** `10` concurrent registrations → `6` succeeded (`200`), `4` cleanly shed (`503`), `peakActive: 2`, `startRssMb: 96`, `peakRssMb: 172`, `endRssMb: 108`, `p50: 784 ms`, `recoveryStatus: 200`. Production hosting memory remains unverified until deployment testing.
- **Verification & reset token storage:**
  - Password reset tokens stored in `app.verifications` with `storeIdentifier: "hashed"` (SHA-256 + base64url).
  - Email verification tokens are **stateless HS256 JWTs** signed with `BETTER_AUTH_SECRET`; configured with `autoSignInAfterVerification: false` so replay cannot issue a session.
- **Session token storage (honest exception — `S3-39`):**
  - `better-auth@1.7.31` stores opaque random tokens in `app.sessions.token` (`TEXT UNIQUE`) while HMAC-SHA256-signing the browser cookie with `BETTER_AUTH_SECRET`. It does **not** currently offer a native hashed-DB session-token option.
  - We deliberately did **not** invent an unaudited crypto wrapper or misleadingly rename `token` to `token_hash`.
  - Compensating controls: HMAC-signed cookies, `disabledPaths` blocking native `/get-session`, `/list-sessions`, `/revoke-*`, `/update-user`, `/change-email`, `/change-password`, and `/delete-user`, stripping `token` from `/sign-up/email` and `/sign-in/email` JSON bodies, safe `/api/sessions` projection omitting `token`, and least-privilege DB role isolation.
- **Rate limiting:** Built-in PostgreSQL storage (`app.rate_limits`) plus app-level atomic upsert rate limiting using SHA-256 hashed keys for per-IP and per-account pre-`scrypt` throttling.

## Alternatives Considered

1. **Custom handwritten auth:** High security risk (subtle bugs in timing, reset replay, session rotation, cookie signing).
2. **Managed third-party auth SaaS (Clerk, Auth0, etc.):** Introduces external vendor lock-in, account prerequisites, and potential recurring fees violating `NFR-COST-001`.
3. **Better Auth (`1.7.31`, self-hosted, PostgreSQL-backed):** Open-source MIT, aligns with Fastify + PostgreSQL + zero-cost constraint.

## Decision

Adopt **`better-auth@1.7.31`** (with `kysely@0.29.10` `PostgresDialect` for explicit `schemaName: "app"`) wrapped behind strict Fastify security middleware (`disabledPaths`, `Origin`/`Referer` CSRF guards, token stripping, local password-policy blocklist, and self-scoped Zod/OpenAPI account routes).

## Trade-offs & Reconsideration Triggers

- **Trade-off:** Session tokens are stored opaque (not hashed) inside `app.sessions.token` (`S3-39` documented exception), mitigated by HMAC-signed cookies, verified rejection of raw/unsigned/bearer/tampered tokens, and zero API/log exposure. Technically recommended for acceptance by the independent reviewer; awaiting final owner sign-off.
- **Trade-off:** `scrypt(N=32768, r=8, p=3)` uses ~32 MiB transiently per concurrent hash; bounded by `AuthWorkLimiter` (atomic slot ownership, default `maxConcurrency=2`, `maxQueue=4`, `503 AUTH_BUSY`) to fit the ~512 MB RAM target.
- **Reconsideration trigger:** Upstream Better Auth release adding native hashed DB session tokens, or any future security advisory affecting `1.7.31`.

## Amendment — 2026-12-29 Password Policy Revision

- Reduced `MIN_PASSWORD_LENGTH` from `15` to `10` (keeping `MAX_PASSWORD_LENGTH = 128`, `scrypt` `N=32768, r=8, p=3, dkLen=64`, no composition rules, and no MFA).
- Wired Better Auth (`apps/api/src/auth.ts`) to import `MIN_PASSWORD_LENGTH` and `MAX_PASSWORD_LENGTH` from `@saved-resources/shared` so all layers share one constant.
- Explicit owner-approved departure from the 15-character single-factor recommendation in NIST SP 800-63B-4. See [`docs/stages/stage-password-policy-revision/01-implementation-and-verification.md`](../stages/stage-password-policy-revision/01-implementation-and-verification.md).
