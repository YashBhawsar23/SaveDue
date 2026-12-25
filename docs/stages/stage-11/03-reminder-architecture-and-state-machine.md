# Stage 11 — Reminder Architecture and State Machine

## 1. Domain Model

- **Active reminder invariant:** A resource may have **at most one** active (`status = 'scheduled'`) revisit reminder at a time, enforced by `uq_reminders_resource_active` in PostgreSQL.
- **Historical rows:** Terminal (`completed` / `cancelled`) rows remain attached to their resource until resource or account deletion, avoiding unbounded event tables while preserving transition auditability and preventing stale reactivation.

## 2. State Machine

| State       | Meaning                                                           | Derived View                                                         | Allowed Transitions                                                                                   |
| ----------- | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `scheduled` | Active one-time revisit reminder awaiting user action             | `upcoming` when `due_at > nowUtc`; `overdue` when `due_at <= nowUtc` | `reschedule`/`snooze` → `scheduled` (`version + 1`); `complete` → `completed`; `cancel` → `cancelled` |
| `completed` | Explicitly completed by owner or via marking resource `completed` | Excluded from upcoming/overdue                                       | **Terminal** (cannot reactivate; `409 REMINDER_TERMINAL`)                                             |
| `cancelled` | Explicitly cancelled by owner or via single/bulk archive          | Excluded from upcoming/overdue                                       | **Terminal** (cannot reactivate; `409 REMINDER_TERMINAL`)                                             |

Triggered/delivered notification semantics are strictly deferred to **Stage 12**. SaveDue never claims an email or in-app notification was sent when a reminder becomes overdue.

## 3. Stage 12 Handover Contract (Durable Dispatch Interface)

Stage 11 persists `app.reminders` as the authoritative durable schedule with zero long-lived per-reminder timers. Stage 12 should introduce:

1. A narrow worker dispatch query using `ix_reminders_due_dispatch_stage12` (`due_at <= now AND status = 'scheduled'`, bounded `LIMIT`).
2. Deterministic occurrence/idempotency key: `reminder:<id>:<due_at_epoch_ms>:<channel>`.
3. Transactional re-check of `user_id`, `resource_id` (`status = 'active'`), `reminder.status = 'scheduled'`, and `reminder.version` before creating notifications or dispatching email.
4. Separate idempotent notification persistence so server suspension/restarts recover missed reminders safely without duplicate sends.
5. Zero broad worker read access to private notes, credentials, or unrelated reminders.
