# Stage 17.1 — Performance and Zero-Cost Compliance

## 1. Zero-Cost Infrastructure (`NFR-COST-001`)

- **Recurring cost:** ₹0 (\$0) / month.
- **New runtime dependencies:** **0**.
- **New external services / APIs:** **0**.
- **Disabled-by-default overhead:** When `OWNER_ADMIN_ENABLED=false`, `loadOwnerDatabaseConfig()` is never called, zero extra PostgreSQL pools or sockets are created, and `/api/owner/*` short-circuits immediately with `404`.
- **Enabled-mode footprint:** Bounded dedicated owner pool (`poolMax: 2`, max `5`, `idleTimeoutMs: 30000`, `connectTimeoutMs: 5000`, `queryTimeoutMs: 5000`), compatible with the 512 MB API container target.

## 2. Database Scale & Indexing Verification

Tested against real PostgreSQL 18.6 in `apps/api/src/owner.integration.test.ts`:

- Seeded synthetic account counts: **100**, **1,000**, and **10,000** rows in `app.users`.
- `getOwnerAccountOverview` (single-snapshot MVCC aggregate) and `listOwnerUsers` (keyset pagination `LIMIT 25`) executed cleanly well under the 2,000 ms bound across all three scales; full scale test (seeding 10,000 rows + 3 overview checks + `EXPLAIN (ANALYZE, BUFFERS)`) finished in **~1.8–2.4 s** total wall time across 3 consecutive runs.
- `EXPLAIN (ANALYZE, BUFFERS)` on `SELECT id, email, email_verified, created_at FROM app.users ORDER BY created_at DESC, id DESC LIMIT 25` confirmed index-backed scan using `ix_users_created_at_id` (added in migration `0017_owner_admin_readonly.sql`).

## 3. Frontend Bundle Footprint

- Production Vite build (`apps/web/dist`):
  - `index.html`: `0.72 kB` (gzip `0.43 kB`)
  - `index-*.css`: `55.03 kB` (gzip `10.87 kB`)
  - `index-*.js`: `628.00 kB` (gzip `169.35 kB`)
- Owner page avoided importing Zod directly into the browser bundle (uses lightweight runtime type guards in `apps/web/src/lib/owner-api.ts`).
- Bundle leak scan for `OWNER_USER_ID`, `OWNER_EXPECTED_EMAIL`, `DATABASE_OWNER_URL`, `DATABASE_TEST_OWNER_URL`, `OWNER_DB_PASSWORD`, `TEST_OWNER_DB_PASSWORD`, `saved_resources_owner`, and `saved_resources_test_owner`: **0 hits**.
