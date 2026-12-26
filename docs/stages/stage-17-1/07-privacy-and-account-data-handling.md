# Stage 17.1 — Privacy and Account Data Handling

## 1. Strict Data Minimisation

The owner interface exposes **only**:

- `email` (registered email address)
- `emailVerified` (boolean verification status)
- `createdAt` (UTC registration timestamp)
- `id` (opaque internal identifier strictly for stable keyset pagination and React keys — not displayed visually)

Explicitly **excluded** from both the API projection and the PostgreSQL role grants:

- Display name (`name`), avatar (`image`), last-updated timestamp (`updated_at`)
- Password hashes, OAuth tokens, sessions, verification/reset tokens
- Preferences (timezone, AI opt-in, email opt-in)
- Saved URLs, titles, descriptions, categories, tags, personal notes
- Webpage extractions, AI enrichments, AI usage ledger
- Reminders, notifications, delivery records, unsubscribe tokens, quota buckets

## 2. Deletion & Non-Retention

- Stage 17.1 creates **no** shadow deleted-account table or historical email log.
- When a user deletes their account, it disappears immediately from `GET /api/owner/overview` counts and `GET /api/owner/users` directory pages.

## 3. Accurate Disclosure (No Overclaiming)

`SECURITY.md` and `docs/stages/stage-17/12-privacy-data-inventory-and-retention.md` are updated to accurately disclose that, when explicitly enabled by configuration, the designated application owner can read registered email address, verification status, and registration date via a restricted read-only PostgreSQL role. User content remains inaccessible to the owner interface and database role.

## 4. Zero Browser Persistence & Log Hygiene

- Zero email addresses written to URLs, pagination cursors, `localStorage`, `sessionStorage`, OpenAPI descriptions, or security logs.
- `scripts/review-archive.mjs` blocks `OWNER_DB_PASSWORD`, `TEST_OWNER_DB_PASSWORD`, `DATABASE_OWNER_URL`, `DATABASE_TEST_OWNER_URL`, `OWNER_USER_ID`, and `OWNER_EXPECTED_EMAIL` from ever entering review archives.
