# Stage 04 — Security and Isolation Verification

- **Updated:** 2026-12-22 (Stage 04-R)
- **Database:** PostgreSQL `18.6` (`saved_resources_test`, restricted role `saved_resources_test_app`)

## 1. Authentication, Authorisation & Cross-Account Matrix (All 5 Routes)

| Scenario                                         | `POST /api/resources` | `GET /api/resources` | `GET /:id` | `PATCH /:id`            | `DELETE /:id`         |
| ------------------------------------------------ | --------------------- | -------------------- | ---------- | ----------------------- | --------------------- |
| Missing session cookie                           | `401`                 | `401`                | `401`      | `401`                   | `401`                 |
| Revoked session (`DELETE FROM app.sessions`)     | `401`                 | `401`                | `401`      | `401`                   | `401`                 |
| Expired session (`expires_at < now()`)           | `401`                 | `401`                | `401`      | `401`                   | `401`                 |
| Absolute-expired session (`created_at` > 30d)    | `401`                 | `401`                | `401`      | `401`                   | `401`                 |
| Unverified user w/ active session (`email_ver…`) | `403`                 | `403`                | `403`      | `403`                   | `403`                 |
| Invalid `Origin` (CSRF)                          | `403`                 | N/A                  | N/A        | `403`                   | `403`                 |
| User B accessing User A's ID                     | N/A                   | Own rows only        | `404`¹     | `404`¹ (even stale ver) | `204` (row untouched) |
| User B submitting User A's pagination cursor     | N/A                   | Zero A rows leaked   | N/A        | N/A                     | N/A                   |
| Forged `userId` / system / AI / deferred fields  | `400`                 | `400`                | N/A        | `400`                   | N/A                   |

¹ Verified equal `error` JSON payload vs nonexistent random UUID (no existence oracle).

## 2. Direct PostgreSQL RLS Evidence (`app.resources`, `poolMax: 1`)

Verified directly as `saved_resources_test_app` (`NOBYPASSRLS`, non-owner):

- Unset `app.current_user_id`: `SELECT` returns `0` rows; `INSERT` fails with `42501`.
- User A context:
  - `SELECT` returns only User A's resource.
  - Direct cross-user `INSERT` (`user_id = userB.userId`) fails RLS `WITH CHECK` (`42501`).
  - Direct cross-user `UPDATE` targeting User B's row affects `0` rows.
  - Direct cross-user `DELETE` targeting User B's row affects `0` rows.
  - Cross-user ownership transfer (`UPDATE ... SET user_id = userB`) fails RLS `WITH CHECK` (`42501`).
- Same backend PID pool reuse (`poolMax: 1`, fixed from typo `max: 1`): `pidA === pidB`; context cleared to `0` visible rows after both `COMMIT` and induced `ROLLBACK`.
- DDL / policy tampering denied: `ALTER TABLE app.resources DISABLE ROW LEVEL SECURITY` (`42501`) and `ALTER POLICY pol_resources_select ON app.resources USING (true)` (`42501`).

## 3. URL Validation Hardening (`FIX-S4R-01`)

All 8 independently reproduced bypass inputs rejected (unit + `POST`/`PATCH` API tests):

- `http://%31%32%37.1/` (`AMBIGUOUS_HOST`), `http://127.1./` (`AMBIGUOUS_HOST`), `http://0x7f000001./` (`AMBIGUOUS_HOST`), `http://１２７.１/` (`AMBIGUOUS_HOST`)
- `https://[::1]:/` (`MALFORMED_URL`), `https://example..com/` (`MALFORMED_URL`)
- `https://example.com/%zz` (`MALFORMED_PERCENT_ENCODING`), `https://example.com/abc%` (`MALFORMED_PERCENT_ENCODING`)
- Plus unpaired UTF-16 surrogates (`INVALID_UNICODE`), leading/trailing control chars checked pre-trim (`CONTROL_CHARS`), empty interior/leading/trailing hyphen DNS labels, and valid IDN/IPv6/canonical IPv4/valid `%XX` escapes preserved.

## 4. Concurrency, Account Deletion Cascade Rollback & Privacy

- **12× concurrent duplicate URL saves:** strictly `1` `201`, `11` `409 RESOURCE_DUPLICATE`, `1` row stored.
- **Concurrent edits (same `expectedVersion`):** strictly `1` `200`, `1` `409 RESOURCE_VERSION_CONFLICT`.
- **Concurrent updates to same new target URL:** strictly `1` `200`, `1` `409 RESOURCE_DUPLICATE` (zero `500`).
- **Concurrent URL exchange (`A↔B`):** safe `[409, 409]` (zero `40P01` deadlock, zero `500`); both rows preserve original URLs.
- **Concurrent `create` vs `update` same URL:** strictly one winner (`[201, 409]` or `[409, 200]`), zero `500`.
- **Quota race (`quota=3`, 1 saved, 6 concurrent creates):** strictly `2` `201`, `4` `429`; delete reclaims 1 slot.
- **Concurrent update vs delete:** `[200, 404]` + `204`, zero `500`.
- **Bounded lock contention (`55P03` fault proxy):** HTTP `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`.
- **Concurrent `create` (below quota) vs account delete:** strictly `[201, 401]`, `0` surviving rows for deleted user.
- **Real post-`DELETE` mid-transaction cascade rollback (`FIX-S4R-04`):** executed actual `DELETE FROM app.users`, observed `count(*) = 0` inside same tx (`cascadeObservedZeroInsideTx === true`), injected error before `COMMIT`, verified full restoration of user, preferences (`Asia/Kolkata`), session, and all 4 active+archived resources; then completed real deletion (`401` on old session, `0` rows remaining), re-registered same email → new `user_id`, empty library (`[]`), User B untouched.
- **Privacy test with normal request logging ENABLED (`disableRequestLogging: false`):** Pino stream emitted template paths `"/api/resources"` and `"/api/resources/:resourceId"` (`rawLogs.length > 0`) with zero leaks of URL secret canary, title canary, description canary, resource ID, cookie value, or controlled DB error detail canary.
- **Read AND write rate limits:** both hit `429` despite rotating spoofed `X-Forwarded-For` headers.
- **Outbound network test:** `globalThis.fetch` spy confirmed zero outbound calls during save.
