# 03 — Email Delivery and Restricted Beta Access

## 1. Brevo Transactional Email Adapter (`DEPLOY-01`)

Implemented in `apps/api/src/email.ts` and validated in `apps/api/src/config.ts`:

- **Transport selection:** `EMAIL_TRANSPORT=brevo` sends via native `fetch` to the fixed endpoint `https://api.brevo.com/v3/smtp/email` (no configurable URL/host override to eliminate SSRF vectors).
- **Production fail-closed:** When `NODE_ENV=production`, startup fails unless `EMAIL_TRANSPORT=brevo`, `BREVO_API_KEY`, and a valid `EMAIL_FROM_ADDRESS` are configured. `EMAIL_TRANSPORT=memory` and `EMAIL_TRANSPORT=file` are rejected in production.
- **Privacy & tracking minimisation:** Sends plain-text `textContent` only (no HTML body or open-tracking pixel). Global click/open tracking disablement remains a mandatory manual Brevo dashboard step (see `11-manual-owner-setup-guide.md`).
- **Safety & resilience:**
  - `redirect: "error"` rejects HTTP redirects.
  - Bounded `AbortController` timeout via `EMAIL_REQUEST_TIMEOUT_MS`.
  - Zero automatic retries on failure (prevents duplicate emails and quota burn).
  - Strict JSON response validation requiring a non-empty `messageId`.
  - Sanitised `EmailDeliveryError` carries categorical failure reason and HTTP status only — never API keys, recipient addresses, reset/verification tokens, or message bodies.
- **Committed password-change semantics:** When a password change commits in PostgreSQL and the notification email provider returns `429`/failure, the API still returns HTTP `200` with `{ status: "ok", notificationSent: false }` rather than failing the already-committed mutation (verified in `apps/api/src/beta-access.integration.test.ts`).

## 2. Restricted Private-Beta Allowlist (`DEPLOY-02`)

Implemented in `apps/api/src/config.ts` and enforced server-side in `apps/api/src/app.ts`:

- **Configuration:** `BETA_ALLOWLIST_ENABLED` (boolean) and `BETA_ALLOWED_EMAILS` (comma-separated list normalised via `normalizeEmail` and validated via `isValidEmailFormat`). Startup fails closed if enabled and the list is missing, empty, or contains any malformed address. Allowlist values are never exposed to the frontend bundle or public endpoints.
- **Enforcement matrix:**

| Route / Guard                                | Disallowed Email Behaviour                                                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/sign-up/email`               | Checked **before** `scrypt` hashing and DB writes. Returns generic HTTP `200` matching duplicate/allowed registration responses; zero rows created; zero emails sent. |
| `POST /api/auth/sign-in/email`               | Checked **before** `scrypt` hashing. Returns generic HTTP `401 INVALID_CREDENTIALS`.                                                                                  |
| `POST /api/auth/send-verification-email`     | Returns generic HTTP `200`; zero emails sent.                                                                                                                         |
| `POST /api/auth/request-password-reset`      | Returns generic HTTP `200`; zero emails sent.                                                                                                                         |
| `POST /api/auth/reset-password`              | Checks owner email via `getUserProfileById`; rejects removed accounts with generic HTTP `400`.                                                                        |
| `requireVerifiedAuth` (all protected routes) | Immediately revokes session in PostgreSQL, clears auth cookies, returns `403 BETA_ACCESS_RESTRICTED`. Subsequent requests return `401`.                               |
| `POST /api/auth/sign-out`                    | Remains allowed so removed users can sign out cleanly.                                                                                                                |

## 3. Cloud Verification Status

- Unit tests (`apps/api/src/private-beta.test.ts`) and live PostgreSQL integration tests (`apps/api/src/beta-access.integration.test.ts`) verify adapter construction, error sanitisation, fail-closed config, allowlist parity, pre-hash gating, session revocation, and `notificationSent: false` semantics.
- Live Brevo API delivery, sender reputation, spam placement, and disabled click/open tracking on real email clients are **NOT VERIFIED** pending controlled cloud provisioning.
