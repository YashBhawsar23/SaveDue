# ADR-0025: Owner Administration Least-Privilege Architecture and Authorisation

- **Status:** Accepted for Stage 17.1 implementation (pending independent review)
- **Date:** 2026-12-26
- **Related stages:** Stage 03 (Authentication & RBAC boundaries), Stage 17 (Privacy & Security Audit), Stage 17.1 (Owner Administration)

## 1. Context

The application owner (Yash Bhawsar) needs a lightweight, strictly **read-only** visibility interface inside SaveDue (`/app/owner`) to monitor registered user count, verification status breakdown, new registrations in the past 7 and 30 UTC days, and a bounded paginated directory showing only:

- Registered email address
- Registration date (`created_at`)
- Email verification status (`email_verified`)

No account mutation, suspension, deletion, impersonation, CSV export, user content inspection (resources, URLs, notes, categories, tags, reminders, notifications, AI output), credential exposure, or session token exposure is permitted.

The solution must comply with:

- `NFR-COST-001` (₹0 / $0 recurring infrastructure cost)
- 512 MB API container memory budget
- PostgreSQL least-privilege role separation (`migrator` / `app` / `worker`)
- Fail-closed server-side authorisation (disabled by default)
- Zero unnecessary dependencies

## 2. Decision

### 2.1 Dedicated restricted PostgreSQL role (`saved_resources_owner` / `saved_resources_test_owner`)

Rather than reusing `saved_resources_app` (which has broad read/write access to user accounts, sessions, credentials, and application tables) or introducing a `SECURITY DEFINER` function on the app role, Stage 17.1 introduces a dedicated read-only PostgreSQL role:

- Development: `saved_resources_owner`
- Integration/E2E test: `saved_resources_test_owner`
- Production (when explicitly enabled): provisioned separately with the same column-level grants and `DATABASE_OWNER_URL` enforcing `sslmode=verify-full`

Role attributes:

- `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`
- Distinct password (`OWNER_DB_PASSWORD`, `TEST_OWNER_DB_PASSWORD`), cross-environment database/schema/table/sequence/function access explicitly revoked.
- Schema access: `USAGE` on `app` only.
- Table access: **`SELECT (id, email, email_verified, created_at) ON TABLE app.users` ONLY**.
  - Explicitly excluded columns on `app.users`: `name`, `image`, `updated_at`.
  - Zero access to `accounts`, `sessions`, `verifications`, `rate_limits`, `user_preferences`, `resources`, `categories`, `tags`, `resource_tags`, `personal_notes`, `background_jobs`, `resource_extractions`, `resource_enrichments`, `ai_usage_ledger`, `reminders`, `notifications`, `notification_deliveries`, `email_delivery_quotas`, `email_unsubscribe_tokens`, `foundation_metadata`, or `pgmigrations`.
  - Zero `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, or `EXECUTE` privileges anywhere.

Why a dedicated role over `SECURITY DEFINER` RPCs:

1. **Blast-radius containment:** Even if an application bug or SQL injection occurred in the owner query layer, PostgreSQL itself enforces column-level read-only access to the four permitted columns of `app.users`.
2. **Pool isolation & zero idle cost when disabled:** The owner connection pool (`DATABASE_OWNER_URL`, `poolMax: 2`, `idleTimeoutMs: 30000`, `connectTimeoutMs: 5000`, `queryTimeoutMs: 5000`) is created **only** when `OWNER_ADMIN_ENABLED=true`. When disabled (the default), zero extra connections or memory are allocated.
3. **Clear auditability:** Privilege assertions in `owner.integration.test.ts` directly inspect `information_schema` and attempt forbidden SQL queries as the real `saved_resources_test_owner` role.

### 2.2 Fail-closed server-side authorisation

Owner access is controlled strictly by explicit server-side environment configuration:

- `OWNER_ADMIN_ENABLED` (default: `false`). When `false`, `/api/owner/*` returns `404 NOT_FOUND` and no owner DB pool is constructed.
- `OWNER_USER_ID` (required when enabled). Exact immutable `app.users.id` matching the designated owner account.
- `OWNER_EXPECTED_EMAIL` (optional secondary binding). When set, normalised lowercase email must ALSO match the session user's email; **email alone never grants owner access**.

Every `/api/owner/*` request independently enforces:

1. `OWNER_ADMIN_ENABLED === true` and `OWNER_USER_ID` configured (else `404`).
2. `ownerPool` configured and distinct from `app`, `worker`, and `migrator` roles (else `503 SERVICE_UNAVAILABLE`).
3. Valid authenticated session within absolute lifetime (`401` if missing/expired) and `email_verified === true` (`403 EMAIL_NOT_VERIFIED` otherwise) via `requireVerifiedAuth`.
4. Private-beta allowlist enforcement (inherited from `requireVerifiedAuth`).
5. Expected-session-context consistency headers (`x-sr-expected-user-id`, `x-sr-expected-session-id`, returning `409` on mismatch).
6. Exact `ctx.userId === config.OWNER_USER_ID` and (if configured) `normalizeEmail(ctx.email) === config.OWNER_EXPECTED_EMAIL` (else `403 FORBIDDEN`).
7. Dedicated rate-limit bucket (`owner:read`) and `Cache-Control: no-store` (inherited globally for `/api/*`).

Consequences:

- Deleting and recreating an account with the same email yields a new `app.users.id`, so owner access is **not** automatically restored.
- Client headers, query parameters, URL paths, or frontend flags never grant owner access.
- `GET /api/me` returns a non-privileged boolean hint `isOwner` strictly computed server-side for the current authenticated user solely to hide/show the sidebar navigation link. It never leaks `OWNER_USER_ID`, `OWNER_EXPECTED_EMAIL`, or DB configuration.

### 2.3 API status semantics

- `404 NOT_FOUND`: `OWNER_ADMIN_ENABLED=false` (does not advertise disabled feature).
- `401 UNAUTHORIZED` / `SESSION_EXPIRED`: missing or expired session.
- `403 EMAIL_NOT_VERIFIED`: authenticated session whose email is unverified.
- `403 FORBIDDEN`: enabled, verified authenticated user who is not the configured owner.
- `409 SESSION_CONTEXT_MISMATCH`: stale tab headers mismatch active session cookie.
- `429 RATE_LIMITED`: owner read rate limit exceeded.
- `503 SERVICE_UNAVAILABLE`: owner feature enabled but dedicated `ownerPool` is unconfigured or unavailable (never silently falls back to `databasePool`).

### 2.4 Snapshot consistency & keyset pagination

- `GET /api/owner/overview` executes a single atomic PostgreSQL query using `now() AT TIME ZONE 'UTC'` so `verifiedUsers + unverifiedUsers === totalUsers` is guaranteed from one MVCC snapshot.
  - `newLast7Days`: `created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '6 days'` — specifically documented in API & docs: rolling 7 UTC calendar days (today UTC inclusive + 6 prior UTC days) vs exact trailing 168 hours? Wait — let's use exact trailing 7×24h (`now() - interval '7 days'`) and 30×24h (`now() - interval '30 days'`) anchored to one `ref_now` UTC timestamp in the CTE so boundaries are unambiguous, timezone-independent, and deterministic under clock tests.
- `GET /api/owner/users` uses keyset pagination ordered by `(created_at DESC, id DESC)` backed by composite index `ix_users_created_at_id` (added in migration `0017`).
  - Default `limit`: `25`, maximum `limit`: `100`.
  - Opaque cursor: base64url JSON `{ v: 1, scope: "owner-users", createdAt: ISO-8601, id: string }`. **Never contains email addresses.**
  - Response items expose only `{ id, email, emailVerified, createdAt }`. `id` is required solely for stable keyset identity and React keys; emails never appear in URLs, cursors, logs, or OpenAPI examples.

### 2.5 Privacy & non-overclaiming

Having a strictly bounded, owner-only read-only view of account registration email, verification flag, and registration date is consistent with operating a multi-user SaaS account service (authentication, abuse oversight, account support). SavedDue documentation (`SECURITY.md` and `docs/stages/stage-17/12-privacy-data-inventory-and-retention.md`) explicitly discloses this narrow operational access while confirming that user content (saved URLs, notes, categories, tags, reminders, notifications, AI output) remains inaccessible to the owner interface and database role.

## 3. Alternatives Considered

- **Reuse `saved_resources_app` role:** Rejected because it widens blast radius across credentials, sessions, and all user-owned content tables.
- **`SECURITY DEFINER` RPCs owned by `migrator`:** Rejected because a dedicated column-limited `SELECT`-only role enforces least privilege directly via standard PostgreSQL ACLs without elevating execution context inside functions.
- **Store `is_owner` boolean column in `app.users`:** Rejected because config-driven immutable `OWNER_USER_ID` prevents accidental DB flag tampering, supports zero-owner default state, and keeps Stage 17.1 strictly out of account mutation paths.
- **Shadow deleted-account retention table:** Explicitly prohibited by scope; deleted accounts vanish immediately from both overview counts and directory listing.

## 4. Consequences

- Migration `0017_owner_admin_readonly.sql` adds index `ix_users_created_at_id` and conditionally applies column-level `SELECT` grant if the owner role already exists; `scripts/db-bootstrap-roles.mjs` provisions the owner roles and idempotently reapplies the grant.
- Zero runtime overhead or extra connections when `OWNER_ADMIN_ENABLED=false`.
- All integration/E2E CI workflows must provision `saved_resources_test_owner` and pass `DATABASE_TEST_OWNER_URL`.
- Independent review is required prior to committing, merging, or enabling in production.
