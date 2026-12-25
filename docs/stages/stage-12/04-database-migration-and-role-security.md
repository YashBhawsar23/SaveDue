# Stage 12 / 12-R — Database Migration and Role Security

- **Migration:** `packages/database/migrations/0014_notifications_and_delivery.sql` (strictly additive and reversible; updated in place during Stage 12-R prior to merge).
- **Historical migrations:** `0001`–`0013` untouched byte-for-byte.
- **Readiness marker:** Advances `app.foundation_metadata.stage_version` from `stage-11` → `stage-12` (down migration reverts to `stage-11`).

## 1. Schema Summary

- `app.user_preferences`: extended with `in_app_reminders_enabled` (default `true`), `email_reminders_enabled` (default `false` opt-in), `email_unsubscribe_updated_at`.
- `app.email_unsubscribe_tokens`: dedicated multi-token table storing SHA-256 hex hashes (`token_hash UNIQUE`), `issued_at`, `expires_at`, `consumed_at`, `revoked_at`, allowing multiple emails' unsubscribe links to remain usable simultaneously.
- `app.notifications`: `UNIQUE (user_id, occurrence_key)`, composite FKs `ON DELETE CASCADE`, indexes on `(user_id, created_at DESC, id DESC)` and partial unread index `WHERE read_at IS NULL`.
- `app.notification_deliveries`: `UNIQUE (user_id, occurrence_key)`, composite FKs `ON DELETE CASCADE`, `quota_deferred` status & `requeue_seq` (`0`–`1000`), status/timestamp/fence `CHECK` constraints, retry, reconcile, and lookup indexes.
- `app.email_delivery_quotas`: shared durable global-hour, global-day, and user-day buckets.

## 2. Least-Privilege Grants & `FORCE ROW LEVEL SECURITY`

- `saved_resources_app`:
  - `app.notifications`: `SELECT`, `DELETE`, `UPDATE (read_at)` (**no `INSERT`** — cannot forge notifications).
  - `app.notification_deliveries`: `SELECT` only (**cannot forge delivery outcomes**).
  - `app.email_delivery_quotas` & `app.email_unsubscribe_tokens`: **no direct access**.
  - Functions: `EXECUTE` only on `lookup_email_unsubscribe_token`, `confirm_email_unsubscribe_token`, and `revoke_user_unsubscribe_tokens`.
- `saved_resources_worker`:
  - **Zero direct table access** to `app.notifications`, `app.notification_deliveries`, `app.email_delivery_quotas`, `app.email_unsubscribe_tokens`, `app.reminders`, `app.resources`, `app.users`, `app.personal_notes`, or `app.user_preferences`.
  - Functions: `EXECUTE` only on `discover_due_reminders`, `deliver_in_app_notification`, `reserve_email_delivery`, `finalize_email_delivery`, `cleanup_old_notification_quotas`, and `cleanup_expired_unsubscribe_tokens`.
- **Migrator-only `FORCE RLS` policies:** Because PostgreSQL `FORCE ROW LEVEL SECURITY` also restricts non-superuser table owners inside `SECURITY DEFINER` RPCs, explicit owner-scoped policies (`TO saved_resources_migrator` / `saved_resources_test_migrator`) are defined and re-applied idempotently by `scripts/db-bootstrap-roles.mjs`. All roles are `NOINHERIT`.
- All 9 `SECURITY DEFINER` functions pin `SET search_path = pg_catalog, app` and revoke `PUBLIC` execution.
