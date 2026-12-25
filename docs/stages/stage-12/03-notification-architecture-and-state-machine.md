# Stage 12 / 12-R — Notification Architecture and State Machine

## 1. Per-Channel Delivery State Machine (`app.notification_deliveries`)

| State               | Meaning                                                                             | Allowed Next States                                                             |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `pending`           | Discovered and queued for dispatch                                                  | `processing` (email), `accepted` (in-app), `quota_deferred`, `suppressed`       |
| `quota_deferred`    | Deferred at durable quota bucket rollover **without** consuming `attempt_count`     | `pending` (after window rollover), `suppressed`, `permanent_failure`            |
| `processing`        | Pre-send fence acquired and durable quotas reserved; HTTP send may be in flight     | `accepted`, `retryable_failure`, `permanent_failure`, `ambiguous`, `suppressed` |
| `accepted`          | In-app row inserted OR external email provider returned valid 2xx with `messageId`  | **Terminal** (never re-sent)                                                    |
| `retryable_failure` | Definitively non-accepted transient failure (e.g., HTTP 429, pre-connect DNS error) | `processing`, `quota_deferred`, `suppressed`, `permanent_failure`               |
| `permanent_failure` | Unrecoverable error (invalid credentials, 4xx, redirect, disabled transport, cap)   | **Terminal**                                                                    |
| `ambiguous`         | Timeout, crash after reserve, mid-flight reset, **any 5xx**, or invalid/empty 2xx   | **Terminal for auto-retry** (never blindly retried to prevent duplicates)       |
| `suppressed`        | Reminder changed/cancelled/completed/archived/deleted, opted out, or unverified     | Reopened only if reminder returns to same `due_at` with newer `version`         |

## 2. In-App Notification Lifecycle (`app.notifications`)

- `unread` (`read_at IS NULL`) → `read` (`read_at = COALESCE(read_at, clock_timestamp())`).
- Reading a notification **never** mutates or completes `app.reminders`.
- Provider acceptance for email does **not** claim confirmed inbox placement.

## 3. Canonical Lock Ordering

Every worker & unsubscribe RPC enforces canonical ordering to prevent `40P01` deadlocks against `deleteResource` / `deleteAccount` cascades:

1. Non-locking candidate read (`discover_due_reminders` sorted globally by `(user_id, resource_id, reminder_id)`).
2. `app.users` (`FOR UPDATE` / `SKIP LOCKED` in discovery)
3. `app.resources` (`FOR UPDATE` / `SKIP LOCKED` in discovery)
4. `app.reminders` (`FOR UPDATE` / `SKIP LOCKED` in discovery)
5. `app.user_preferences` (`FOR UPDATE` when updating/unsubscribing/reserving email)
6. `app.notification_deliveries` (`FOR UPDATE` / `SKIP LOCKED` in discovery)
7. `app.background_jobs` (`FOR UPDATE`, verifying active lease token, owner, and fresh post-lock expiry).
8. Quota buckets (`global:day` → `global:hour` → `user:day`), followed by a post-wait job lease recheck.
