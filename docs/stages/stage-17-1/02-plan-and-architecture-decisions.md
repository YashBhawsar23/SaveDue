# Stage 17.1 — Plan and Architecture Decisions

## 1. Objective

Implement a strictly read-only, disabled-by-default owner administration interface (`/app/owner`) enabling the project owner to inspect aggregate registered-account metrics and a minimal, bounded, paginated registration directory — with zero access to user content, credentials, sessions, or account mutation capabilities.

## 2. Key Architectural Decisions

See [`docs/decisions/0025-owner-admin-least-privilege-and-authorisation.md`](../../decisions/0025-owner-admin-least-privilege-and-authorisation.md) for the full ADR. Summary:

1. **Dedicated column-limited PostgreSQL role (`saved_resources_owner` / `saved_resources_test_owner`):**
   - `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`.
   - Granted ONLY `USAGE ON SCHEMA app` and `SELECT (id, email, email_verified, created_at) ON TABLE app.users`.
   - Excluded columns on `app.users`: `name`, `image`, `updated_at`.
   - Zero grants on any other table, sequence, or function in `app` or `public`.
2. **Fail-closed server-side configuration:**
   - `OWNER_ADMIN_ENABLED=false` by default — returns `404`, allocates no owner DB pool.
   - When enabled, requires immutable `OWNER_USER_ID` and dedicated `DATABASE_OWNER_URL` distinct from `app`, `worker`, and `migrator` roles (and `sslmode=verify-full` in production).
   - Optional `OWNER_EXPECTED_EMAIL` serves as a secondary binding only; email alone never grants access.
3. **Zero-fallback pool isolation:**
   - `/api/owner/*` routes strictly require `options.ownerPool` and never fall back to `databasePool` (`503 SERVICE_UNAVAILABLE` if unavailable).
4. **Snapshot-consistent metrics & keyset pagination:**
   - Single MVCC query for `GET /api/owner/overview` anchored to one UTC `now()` timestamp.
   - Keyset pagination `(created_at DESC, id DESC)` backed by `ix_users_created_at_id` (migration `0017`).
   - Opaque base64url cursor `{ v: 1, scope: "owner-users", createdAt, id }` — zero emails in cursors or URLs.
5. **Minimal React UI in existing `AppShell`:**
   - Conditional `Owner` sidebar link rendered only when server-computed `GET /api/me` returns `isOwner: true` (UX hint only; backend enforces independently on every request).
   - Responsive desktop table and 320px mobile stacked card list with wrapping for long and Unicode email addresses.
