# Stage 12 / 12-R — Preferences and Unsubscribe Security

## 1. Persistent User Preferences

- `in_app_reminders_enabled`: defaults to **`true`**.
- `email_reminders_enabled`: defaults to **`false`** (opt-in; existing users are never silently subscribed).
- Changing `email_reminders_enabled` (opt-out or renewed opt-in) under canonical owner lock calls `app.revoke_user_unsubscribe_tokens(user_id)`, revoking all prior unrevoked tokens so old email links cannot disable a renewed subscription.
- Disabling reminder emails immediately blocks pending email retries at `reserve_email_delivery()` and **never** affects Better Auth verification, password-reset, or security emails.

## 2. Multi-Token Confirmation-Gated Unsubscribe Flow

- Tokens are 32 cryptographically random bytes encoded as `base64url`, generated in worker memory.
- PostgreSQL stores **only** SHA-256 hex hashes in dedicated table `app.email_unsubscribe_tokens` (`FORCE RLS`, zero direct `app`/`worker` access, scoped expiry default 90 days). Issuing a new reminder email inserts a new token row without invalidating prior active emails' links.
- **`GET /api/notifications/unsubscribe?token=...`:** Read-only check via `app.lookup_email_unsubscribe_token()`. Returns `{ valid: true }` or `{ valid: false, reason: "invalid" | "expired" }`. **Zero mutation** — email link scanners cannot unsubscribe users.
- **`POST /api/notifications/unsubscribe`:** Origin-checked, rate-limited explicit confirmation via canonically locked `app.confirm_email_unsubscribe_token()` (`users -> user_preferences -> email_unsubscribe_tokens`). Keeps `revoked_at NULL` so repeated submissions before re-opt-in remain idempotent (`200 { unsubscribed: true }`). Invalid/expired/revoked tokens return `400` with zero enumeration.
- Expired/revoked rows are pruned in bounded batches by `worker:cleanup` via `app.cleanup_expired_unsubscribe_tokens()`.
- Never grants account authentication or reveals email addresses, user IDs, or resource metadata.
