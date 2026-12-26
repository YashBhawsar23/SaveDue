# Stage 17.1 — Owner Authorisation and Security Model

## 1. Threat Model & Controls

| Threat                                  | Mitigation                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature accidentally enabled by default | `OWNER_ADMIN_ENABLED` defaults to `false`; returns `404 NOT_FOUND` and skips owner pool creation.                                                              |
| Privilege escalation via email reuse    | Owner check requires immutable `OWNER_USER_ID` + `email_verified=true`. Deleting and recreating an account with the same email yields a new ID and gets `403`. |
| Email-only spoofing or email change     | Optional `OWNER_EXPECTED_EMAIL` is an **additional** check only; never grants owner access alone.                                                              |
| Unverified owner session                | `requireVerifiedAuth` rejects unverified sessions with `403 EMAIL_NOT_VERIFIED`.                                                                               |
| Spoofed client headers or query params  | Authorisation derives exclusively from server-verified Better Auth session + server env config; `.strict()` Zod query schemas reject unknown params.           |
| Stale cross-tab session confusion       | `x-sr-expected-user-id` and `x-sr-expected-session-id` enforced via `requireVerifiedAuth` (`409 SESSION_CONTEXT_MISMATCH`).                                    |
| Database blast radius / bug in query    | Dedicated `saved_resources_owner` role holds column-level `SELECT (id, email, email_verified, created_at) ON app.users` ONLY; PostgreSQL rejects all else.     |
| Accidental fallback to `app` DB pool    | `registerOwnerRoutes` accepts `ownerPool` only; returns `503 SERVICE_UNAVAILABLE` when missing.                                                                |
| Scraping / brute-force polling          | Dedicated `owner:read` rate-limit bucket (default 60 req / 60s per owner ID, `429` + `Retry-After`).                                                           |
| Browser caching / shared device leaks   | Global `Cache-Control: no-store` on `/api/*`; zero `localStorage`/`sessionStorage`; query keys scoped by `userId` and purged on sign-out/expiry/revocation.    |
| Sensitive leakage in logs or archives   | No emails in URLs, cursors, security event logs, or OpenAPI descriptions; archive secret regex blocks owner env keys.                                          |

## 2. Independent Verification Chain on Every `/api/owner/*` Request

1. Feature flag check: `config.OWNER_ADMIN_ENABLED && config.OWNER_USER_ID` else `404`.
2. `requireVerifiedAuth`: session validity (`401`), absolute lifetime (`401`), email verification (`403`), private-beta allowlist (`403`), expected session context (`409`).
3. `isOwnerIdentity`: exact `userId === OWNER_USER_ID`, `emailVerified === true`, optional `normalizeEmail(email) === OWNER_EXPECTED_EMAIL` else `403`.
4. Dedicated pool availability: `ownerPool` present else `503`.
5. Rate limiter: `owner:read` scoped by `ctx.userId` else `429`.
6. Read-only query executed exclusively through `ownerPool` (PostgreSQL column-level ACL enforced).

## 3. UI Hint vs Enforcement

`GET /api/me` and `PATCH /api/me` return a non-privileged boolean `isOwner` computed server-side solely for the authenticated user to conditionally display the sidebar link. It never exposes `OWNER_USER_ID`, `OWNER_EXPECTED_EMAIL`, or `DATABASE_OWNER_URL`. Calling `/app/owner` directly or bypassing the UI is always stopped server-side with `403` or `404`.
