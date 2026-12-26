# Stage 17.1 — Known Issues and Handover

## 1. Status

Stage 17.1 implementation, self-review, remediation, documentation, screenshots, and full verification are complete. Stopped cleanly at the **independent-review gate** (no commit, push, merge, deployment, or Stage 18 work performed).

## 2. Residual Limitations & Operational Notes (Owner Decisions Required Before Enabling in Production)

1. **Production role provisioning:** Before setting `OWNER_ADMIN_ENABLED=true` in production, the project owner must manually create the dedicated read-only PostgreSQL role (`saved_resources_owner` or equivalent) with `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT` and grant ONLY `USAGE ON SCHEMA app` and `SELECT (id, email, email_verified, created_at) ON TABLE app.users`, and provide `DATABASE_OWNER_URL` with `sslmode=verify-full`.
2. **Owner account binding:** No owner account or email was fabricated or auto-created. To enable locally or in production, set `OWNER_ADMIN_ENABLED=true`, `OWNER_USER_ID=<immutable app.users.id>`, and optionally `OWNER_EXPECTED_EMAIL=<lowercase owner email>`.
3. **CI secrets/env:** `.github/workflows/ci.yml` has been updated to pass `OWNER_DB_PASSWORD`, `TEST_OWNER_DB_PASSWORD`, and `DATABASE_TEST_OWNER_URL` using disposable CI-only credentials matching the existing CI PostgreSQL service convention.
4. **No search/filter/export in owner directory:** By explicit scope, `/app/owner` provides read-only aggregate counts and newest-first paginated browsing only — no email search, CSV export, mutation, suspension, impersonation, or user content access.
5. **Account deletion leaves no shadow record:** Deleting an account removes it immediately from both overview counts and the directory listing.

## 3. Preserved Artifacts & Working Tree Safety

- Existing uncommitted private-beta preparation files remain intact and unmodified outside the scoped additions in `.env.example`, `apps/api/src/config.ts`, `apps/api/src/app.ts`, `apps/api/src/index.ts`, `apps/web/vite.config.ts`, and `scripts/review-archive.mjs`.
- Historical migrations `0001`–`0016` remain byte-for-byte unchanged.
- All prior review archives are preserved.
- New review archive generated for independent review: `F:\saved-resources-stage-17-1-review.zip`.

## 4. Next Step

Independent review of `F:\saved-resources-stage-17-1-review.zip`. Do not commit, push, merge, deploy, or begin Stage 18 until authorised.
