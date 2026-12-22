# Stage 03 — Security and Isolation Verification

- **Date:** 2026-12-21
- **Environment:** Isolated PostgreSQL `18.6` (`saved_resources_test` using restricted `saved_resources_test_app` / `saved_resources_test_migrator`) + Chromium `1259` + `@axe-core/playwright`.

## 1. Cross-Account Isolation Matrix (User A vs. User B)

| Control                                                            | Test Result                          | Evidence                                                             |
| ------------------------------------------------------------------ | ------------------------------------ | -------------------------------------------------------------------- |
| A reads A's `/api/me` and preferences                              | **PASS**                             | `auth.integration.test.ts` + E2E                                     |
| B reads B's `/api/me` and preferences                              | **PASS**                             | `auth.integration.test.ts` + E2E                                     |
| A cannot impersonate B via body/id/userId/role/email/emailVerified | **PASS** (`400`)                     | `.strict()` Zod schemas reject all forbidden fields                  |
| A cannot revoke B's session                                        | **PASS** (`404`)                     | `DELETE /api/sessions/:id` scoped to `user_id`; B stays `200`        |
| A cannot delete B's account                                        | **PASS**                             | `POST /api/account/delete` derives user exclusively from session     |
| A's deletion removes A's rows and preserves B                      | **PASS**                             | `auth.integration.test.ts` + E2E reload of B                         |
| A's logout / revocation leaves B intact                            | **PASS**                             | Independent sessions tested                                          |
| Unset `app.current_user_id` RLS query on `app.user_preferences`    | **PASS** (`0` rows / `42501` insert) | Direct `appPool` query as `saved_resources_test_app`                 |
| Pooled connection reuse A → B → unset (`pg_backend_pid()` matched) | **PASS** (zero leakage)              | `withUserTransaction` uses transaction-local `set_config(..., true)` |

## 2. Security Controls Verified

- **Authentication & session boundaries:** Missing/revoked/expired cookies return `401`; unverified accounts return `403`; `autoSignIn: false`; `autoSignInAfterVerification: false`; `cookieCache: { enabled: false }`.
- **Disabled native Better Auth routes:** `/api/auth/get-session`, `/list-sessions`, `/delete-user`, `/update-user`, `/change-email`, `/change-password` all verified returning `404`.
- **Password & token protection:** `scrypt` hashed in `app.accounts.password`; reset tokens SHA-256 hashed in `app.verifications.identifier`; concurrent reset replay returns `[200, 400]`; `token` stripped from JSON bodies.
- **CSRF / Origin / Redirect / Host poison:** Untrusted `Origin`, `null`, cross-site `Sec-Fetch-Site`, and missing cookie-bearing origins rejected (`403`); spoofed `Host` headers ignored; external/protocol-relative callbacks blocked.
- **Rate limiting:** Pre-`scrypt` & pre-email durable PostgreSQL limits verified (`429` + `Retry-After`); concurrent atomic upsert (`3` allowed / `3` denied, zero `23505`).
- **Logging & bundle safety:** Sanitised Better Auth logger callback prevents raw `23505` email leakage; frontend bundle scan confirmed `0` server secrets or DB/auth packages; `localStorage` and `sessionStorage` empty.
- **Honest documented exception (`S3-39`):** Better Auth `1.7.31` stores opaque random session tokens in `app.sessions.token` paired with HMAC-SHA256-signed cookies (see `ADR-0008`).
