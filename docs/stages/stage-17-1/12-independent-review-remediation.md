# Stage 17.1-R — Independent Review Remediation

## 1. Summary

All four confirmed independent-review findings from Stage 17.1 have been reproduced where practical, resolved strictly in scope without introducing any new database migration or dependency, verified against real PostgreSQL 18.6 and Playwright Chromium, and packaged into `F:\saved-resources-stage-17-1-r-review.zip`.

Migrations `0001`–`0016` and applied migration `0017_owner_admin_readonly.sql` remain unchanged.

---

## 2. Pre-Fix Reproduction Evidence

Executed against the unfixed build on isolated PostgreSQL 18.6 (`127.0.0.1:55432`):

1. **FIX-S17.1R-01:**
   - `loadOwnerDatabaseConfig()` accepted `DATABASE_OWNER_URL` targeting `saved_resources_test` alongside `DATABASE_URL` targeting `saved_resources_dev`.
   - `loadOwnerDatabaseConfig()` accepted `DATABASE_OWNER_URL` with no username (`postgresql://127.0.0.1:55432/saved_resources_dev`).
2. **FIX-S17.1R-02:**
   - Three synthetic accounts seeded within the same millisecond (`.123900Z`, `.123500Z`, `.123100Z`) traversed at `limit=1` produced only `['repro-s171r-1']` (2 of 3 accounts silently skipped due to JavaScript `Date` millisecond truncation).
3. **FIX-S17.1R-04:**
   - A synthetic account created with `now() + interval '2 days'` was counted inside `newLast7Days` (`newLast7Days = 4, totalUsers = 4`).
   - Under `SET TIME ZONE 'America/New_York'` across the `2026-03-08` spring-forward DST boundary, `'2026-03-14T12:00:00Z'::timestamptz - interval '7 days'` evaluated to `2026-03-07T13:00:00Z` while `- interval '168 hours'` evaluated to `2026-03-07T12:00:00Z` (`same_under_dst: false`).

---

## 3. Root Causes and Implemented Corrections

### FIX-S17.1R-01 — Runtime owner database identity and isolation (High)

- **Root cause:** `loadOwnerDatabaseConfig()` only compared usernames against `DATABASE_URL`/`WORKER`/`MIGRATION` without requiring an explicit username, rejecting reserved admin roles, checking effective `(canonicalHost, port, database)` target equality against `DATABASE_URL`, or rejecting ambiguous query params in all modes. Queries executed directly on `ownerPool.query(...)` without verifying the exact executing connection's identity or effective least-privilege permissions.
- **Correction:**
  - `packages/database/src/config.ts`:
    - Strengthened `loadOwnerDatabaseConfig()` to require an explicit non-empty username, reject reserved administrative role names (`postgres`, `root`, `supabase_admin`, `rdsadmin`), reject ambiguous query parameters in all environments, require `DATABASE_URL`, assert exact effective target match via `isSameDatabaseTarget()`, reject role reuse across `DATABASE_URL`, `DATABASE_WORKER_URL`, `DATABASE_MIGRATION_URL`, and `ADMIN_DATABASE_URL`, and preserve `sslmode=verify-full` in production.
    - Added `OwnerDatabaseIdentityError` and `verifyOwnerDatabaseConnection(queryable, expectedIdentity)` reusing `verifyConnectedDatabaseIdentity(..., { requireRestricted: true })` and verifying `rolinherit = false`, zero `pg_auth_members` memberships, exact `SELECT` grant on `(id, email, email_verified, created_at)`, zero `SELECT` on `(name, image, updated_at)`, zero write privileges on `app.users`, zero privileges on any other `app` table/view/materialized/foreign table, zero `app` function `EXECUTE`, and zero `app` sequence privileges.
  - `packages/database/src/owner-repo.ts`:
    - Added `withVerifiedOwnerClient(ownerPool, expectedIdentity, fn)` which checks out one `PoolClient`, verifies that **exact** client via `verifyOwnerDatabaseConnection`, destroys the connection on identity failure (`client.release(true)`), and guarantees zero directory SQL executes when verification fails.
    - Updated `getOwnerAccountOverview` and `listOwnerUsers` to execute exclusively through `withVerifiedOwnerClient`.
  - `apps/api/src/index.ts`, `apps/api/src/app.ts`, `apps/api/src/owner-routes.ts`:
    - Required `DATABASE_URL` when `OWNER_ADMIN_ENABLED=true`, verified startup owner client before listening, threaded `expectedOwnerIdentity` explicitly into `buildApp`/`registerOwnerRoutes`, failed closed with `503` when either `ownerPool` or `expectedOwnerIdentity` is absent, and treated `OwnerDatabaseIdentityError` as a sanitised fatal startup config error / runtime `503`.

### FIX-S17.1R-02 — Preserve PostgreSQL timestamp precision in pagination (Medium)

- **Root cause:** `encodeOwnerUsersCursor` / `decodeOwnerUsersCursor` passed `created_at` through JavaScript `Date`, truncating PostgreSQL's 6-digit microsecond precision to 3-digit milliseconds.
- **Correction:**
  - `packages/database/src/owner-repo.ts`:
    - Queries exact canonical UTC microsecond string directly from PostgreSQL: `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor`, kept separate from `created_at_display` (`MS`).
    - Added strict `isValidCanonicalPgTimestamp()` validating exact 6-digit microsecond format and integer calendar validity without passing microseconds through `Date`.
    - Binds exact unmodified `createdAtCursor` into `WHERE (created_at, id) < ($1::timestamptz, $2::text)`, preserving `ix_users_created_at_id` ordering and email-free bounded cursors.

### FIX-S17.1R-03 — Immediate owner capability revocation (Medium)

- **Root cause:** `OwnerDashboardPage` did not synchronously hide/reset/purge owner data when server-confirmed `isOwner` changed on the same account/session, nor cancel/purge owner caches when capability changed outside `/app/owner`.
- **Correction:**
  - `apps/web/src/lib/owner-api.ts`: Added monotonic `ownerCapabilityActive` + `ownerCapabilityGeneration` tracker (`setOwnerCapabilityActive`, `getOwnerCapabilityGeneration`, `isOwnerCapabilityActive`) rejecting pre-dispatch and post-response requests if capability was revoked.
  - `apps/web/src/auth-context.tsx`: Calls `setOwnerCapabilityActive` synchronously inside `applyAuthenticated`, `applyUnauthenticated`, `clearAccount`, `handleContextMismatch`, and `applyTransientRevalidationFailure` (stripping `isOwner: false` when server-confirmed status is temporarily unavailable without demoting ordinary verified sessions).
  - `apps/web/src/lib/query-client.tsx` & `apps/web/src/App.tsx`: Passed `userId` and `isOwner` to `UserQueryProvider` so any revocation cancels and removes `[userId, "owner"]` caches globally — even while on another page — while leaving ordinary user caches intact.
  - `apps/web/src/pages/OwnerDashboardPage.tsx`: Synchronously hides all owner metrics/emails whenever `account?.isOwner !== true`, remounts `OwnerDashboardContent` keyed by `${userId}:${sessionGeneration}` to reset pagination automatically, cancels/purges owner caches on unmount/revocation/`403`/`404`/`401`/`409`, and updates rolling labels to `Exact 168h rolling (UTC)` and `Exact 720h rolling (UTC)`.

### FIX-S17.1R-04 — Exact rolling registration periods (Medium)

- **Root cause:** `getOwnerAccountOverview` used `interval '7 days'` / `interval '30 days'` (calendar days sensitive to DST under non-UTC session timezones) without an upper bound (`<= ref.as_of`).
- **Correction:**
  - `packages/database/src/owner-repo.ts`: Updated to exact elapsed hours (`interval '168 hours'` and `interval '720 hours'`) strictly bounded on both ends (`>= ref.as_of - interval '168 hours' AND <= ref.as_of`, `>= ref.as_of - interval '720 hours' AND <= ref.as_of`), with optional deterministic `referenceTime` override for tests (`now()` in production).

---

## 4. Regression Test Evidence

- **Unit (`apps/api/src/owner-config.test.ts`):**
  - Valid/invalid `loadOwnerDatabaseConfig` matrix (missing URL, missing username, reserved `postgres`, host/port/DB mismatch, ambiguous params, app/worker/migration/admin role reuse, prod `sslmode=verify-full`).
  - `withVerifiedOwnerClient` fake-client test proving zero directory SQL runs and `release(true)` destroys bad connections on identity mismatch.
  - Microsecond cursor round-trip, rejection of millisecond-truncated cursors, invalid calendar dates, extra keys, and email injection.
- **Unit (`apps/web/src/stage17-1.test.tsx`):**
  - All 6 required scenarios: valid owner flow, same-session `isOwner: true -> false` immediate hide + cache purge + ordinary cache preservation, revocation while pending, delayed 200 OK discarded after revocation, revocation while outside `/app/owner` followed by navigation back, direct ordinary-user navigation (zero `/api/owner/*` fetches), `403`/`503`/`429`/`401`, and zero browser storage.
- **Live PostgreSQL 18.6 (`apps/api/src/owner.integration.test.ts`):**
  - 5/5 consecutive clean runs (6/6 tests each): column-level least privilege (`42501`), `withVerifiedOwnerClient` failures (wrong DB, wrong role, runtime role as owner, temporary `GRANT SELECT (name)`, temporary `GRANT SELECT ON app.resources` — all revoked in `finally`, zero directory SQL), full HTTP auth matrix (`404`/`401`/`403`/`409`/`503` missing pool/identity/`429`), microsecond + identical-timestamp pagination traversal at page sizes `1` and `2`, exact `168h`/`720h` UTC & `America/New_York` DST boundary tests, and 10k-row `EXPLAIN ANALYZE` using `ix_users_created_at_id`.

---

## 5. Final Verification Results

| Check                                            | Result   | Details                                                                            |
| ------------------------------------------------ | -------- | ---------------------------------------------------------------------------------- |
| `owner.integration.test.ts` ×5 consecutive       | **PASS** | 5/5 runs, 6/6 tests each                                                           |
| `npm ci`                                         | **PASS** | Reproducible install, 0 vulnerabilities                                            |
| `npm run check`                                  | **PASS** | `format:check`, `lint`, `typecheck`, **54/54 files (382/382 tests)**, `build`      |
| `npm run test:coverage`                          | **PASS** | All files: `55.38%` stmts, `49.23%` branch, `59.79%` funcs, `57.25%` lines         |
| `npm audit --audit-level=low`                    | **PASS** | 0 vulnerabilities                                                                  |
| `npm run db:bootstrap-roles`                     | **PASS** | Both dev and test owner roles verified with isolated column-level grants           |
| `node scripts/verify-migration-history.mjs`      | **PASS** | Fresh `0001`–`0017`, `0017` down/up, `0016` forward-only refusal, clean teardown   |
| Full `npm run test:integration`                  | **PASS** | **23/23 suites, 126/126 tests** (244.84s)                                          |
| Full `npm run test:e2e`                          | **PASS** | **14/14 tests** (3.6m), desktop + 320px mobile, 0 axe violations, 0 overflow       |
| `npm run db:status:test`                         | **PASS** | `0001`–`0017`, `pending: []`                                                       |
| Bundle leak scan (`apps/web/dist`)               | **PASS** | 0 hits for owner IDs, emails, DB URLs, passwords, or role names                    |
| Refreshed Stage 17.1 screenshots inspected       | **PASS** | Confirm `Exact 168h rolling (UTC)` / `Exact 720h rolling (UTC)` and clean wrapping |
| Historical screenshots restored                  | **PASS** | Stages `03`, `06`, `07`, `13-1`, `16` restored                                     |
| `git diff --check` & `git diff --cached --check` | **PASS** | Clean                                                                              |
| Isolated PostgreSQL status                       | **PASS** | Confirmed stopped                                                                  |

---

## 6. Final Pre-Commit Corrections (`FIX-01` & `FIX-02`)

Following the Stage 17.1-R independent review, two additional targeted corrections were completed without modifying migrations `0001`–`0017`, dependencies, UI design, or private-beta preparation files:

### FIX-01 — Complete effective column-level privilege verification

- **Root cause:** `verifyOwnerDatabaseConnection()` inspected table-level `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/`REFERENCES`/`TRIGGER` on `app.users`, hardcoded only `name`/`image`/`updated_at` for excluded `SELECT` checks, checked only `SELECT` at the column level on other `app` relations, and did not verify absence of database/schema `CREATE` privileges or object ownership.
- **Correction (`packages/database/src/config.ts`):**
  - Checks `pg_attribute` on `app.users` so any `SELECT` privilege on any column outside `('id', 'email', 'email_verified', 'created_at')` fails verification (`extra_users_select_count = 0`).
  - Checks `has_any_column_privilege(current_user, 'app.users'::regclass, 'INSERT, UPDATE, REFERENCES')` to catch column-level write/reference grants.
  - Checks `has_any_column_privilege(current_user, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')` on all other relations/views/materialised views/foreign tables in schema `app`.
  - Checks `has_database_privilege(..., 'CREATE')`, `has_schema_privilege(..., 'app'|'public', 'CREATE')`, and confirms the owner role does not own the database, schemas `app`/`public`, or any relation/sequence/function in `app`.
- **Regression evidence (`apps/api/src/owner.integration.test.ts`):** Temporarily granted and restored in `finally`: `SELECT (name)`, `INSERT (email)`, `UPDATE (email)`, and `REFERENCES (id)` on `app.users`; `SELECT`, `UPDATE (original_url)`, and `REFERENCES (id)` on `app.resources`; and `CREATE` on schema `app`. Every grant caused `OwnerDatabaseIdentityError` with zero directory SQL executed, and the restored restricted role succeeded cleanly.

### FIX-02 — StrictMode-compatible owner dashboard lifecycle

- **Root cause:** `OwnerDashboardContent` set `revokedRef.current = true` inside its unmount/cleanup effect without resetting it (breaking React StrictMode double-effect invocation), called `setOwnerCapabilityActive(true)` during effect setup, and bypassed capability-generation validation when `isOwnerCapabilityActive()` was `false`.
- **Correction (`apps/web/src/pages/OwnerDashboardPage.tsx`):**
  - Removed `revokedRef.current = true` and `setOwnerCapabilityActive(true)` from `OwnerDashboardContent`'s mount/cleanup effect; cleanup now only cancels in-flight owner queries (`queryClient.cancelQueries`).
  - Genuine revocation remains latched exclusively in `purgeAndLatchRevoked()` (`403`/`404`) and `handleExpiryOnce()` (`401`/`409`), and parent `OwnerDashboardPage` enforces `account?.isOwner === true && isOwnerCapabilityActive()` so remounting with stale frontend state never reactivates a revoked permission or dispatches requests.
  - Removed the conditional bypass and now passes `capturedOwnerGen` unconditionally to `ownerApi.getOverview()` and `ownerApi.listUsers()`.
- **Regression evidence (`apps/web/src/stage17-1.test.tsx`):** Added tests verifying valid loading and pending-request handling under `<StrictMode>`, zero reactivation/zero requests on remount after genuine `403` revocation, and zero request dispatch when `isOwnerCapabilityActive()` is `false` despite stale `account.isOwner: true`.

### Final Pre-Commit Verification Results

| Check                                   | Result   | Details                                                                           |
| --------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| `npm run check`                         | **PASS** | `format:check`, `lint`, `typecheck`, **54/54 files (384/384 tests)**, `build`     |
| Full `npm run test:integration`         | **PASS** | **23/23 suites, 126/126 tests** (249.78s), incl. all 8 live `FIX-01` grant checks |
| Full `npm run test:e2e`                 | **PASS** | **14/14 tests** (3.6m), desktop + 320px mobile, 0 axe violations                  |
| Historical screenshots restored         | **PASS** | Stages `03`, `06`, `07`, `13-1`, `16` restored                                    |
| `git diff --check` & `--cached --check` | **PASS** | Clean                                                                             |
| Isolated PostgreSQL status              | **PASS** | Confirmed stopped                                                                 |

---

## 7. Remaining Production Setup Requirements

1. Provision a dedicated read-only PostgreSQL role (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`) with **only** `USAGE ON SCHEMA app` and `SELECT (id, email, email_verified, created_at) ON TABLE app.users`.
2. Supply `DATABASE_OWNER_URL` targeting the exact same host, port, and database as `DATABASE_URL` with `sslmode=verify-full` and a distinct owner username.
3. Explicitly set `OWNER_ADMIN_ENABLED=true`, immutable `OWNER_USER_ID`, and optional `OWNER_EXPECTED_EMAIL` only when ready to enable.
4. Keep `OWNER_ADMIN_ENABLED=false` (default) when owner visibility is not needed.
