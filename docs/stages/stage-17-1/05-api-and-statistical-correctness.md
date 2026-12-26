# Stage 17.1 — API and Statistical Correctness

## 1. Endpoints

| Method | Path                  | Auth & Role                         | Purpose                                                         |
| ------ | --------------------- | ----------------------------------- | --------------------------------------------------------------- |
| `GET`  | `/api/owner/overview` | Verified owner + `ownerPool` + flag | Single-snapshot aggregate account counts & UTC growth windows.  |
| `GET`  | `/api/owner/users`    | Verified owner + `ownerPool` + flag | Bounded keyset-paginated directory (default 25, max 100 items). |

## 2. Overview Metrics Semantics

Executed in one SQL statement (`WITH ref AS (SELECT now() AS as_of) ... FROM ref LEFT JOIN app.users u ON true GROUP BY ref.as_of`):

- `totalUsers`: count of currently existing rows in `app.users`.
- `verifiedUsers`: count with `email_verified = true`.
- `unverifiedUsers`: count with `email_verified = false`.
- `newLast7Days`: count with `created_at >= ref.as_of - interval '168 hours' AND created_at <= ref.as_of` (exact 168 elapsed hours UTC, independent of session timezone or DST).
- `newLast30Days`: count with `created_at >= ref.as_of - interval '720 hours' AND created_at <= ref.as_of` (exact 720 elapsed hours UTC, independent of session timezone or DST).
- `asOf`: ISO-8601 UTC timestamp of the snapshot.

Guarantees:

- Always returns exactly 1 row (all zeros) even when `app.users` is empty.
- `verifiedUsers + unverifiedUsers === totalUsers` always holds atomically.
- `newLast30Days >= newLast7Days` always holds atomically.
- Deleted accounts immediately disappear from both metrics and directory listings.

## 3. Directory Pagination & Validation

- Query schema (`ownerUsersQuerySchema`, `.strict()`):
  - `limit`: integer `1..100`, default `25`.
  - `cursor`: optional base64url string matching `/^[A-Za-z0-9_-]+$/`, max length `512`.
  - Unknown query parameters (e.g. `email`, `sort`, `search`) rejected with `400`.
- Opaque cursor payload: `{ v: 1, scope: "owner-users", createdAt: "<YYYY-MM-DDTHH:mm:ss.uuuuuuZ>", id: string }`.
  - Preserves full 6-digit PostgreSQL microsecond precision directly from `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` without truncating through JavaScript `Date`.
  - Exact 4-key check; malformed, millisecond-truncated, invalid-calendar, extra-key, wrong-scope, or invalid-date cursors return `400 INVALID_CURSOR`.
  - Zero email addresses ever placed inside cursors or URLs.
- Deterministic ordering: `ORDER BY created_at DESC, id DESC` with `(created_at, id) < ($1::timestamptz, $2::text)`.
- Projected item fields (strict): `{ id, email, emailVerified, createdAt }`.
