# Stage 11 — Resource Lifecycle and Concurrency

## Canonical Lock Order

Every Stage 11 transaction follows the established lock order compatible with Stages 03–10:

1. `app.users` (`FOR UPDATE` via `lockOwner`)
2. `app.resources` (`ORDER BY id FOR UPDATE`)
3. `app.reminders` (`FOR UPDATE`)
4. `app.background_jobs` (when extraction/enrichment jobs are updated or cancelled)

Account deletion (`accounts-repo.ts`) acquires the per-user credential advisory lock followed by `app.users` → `app.accounts` → `app.sessions` → `app.verifications`, then cascades `app.resources` → `app.reminders`.

## Resource Lifecycle Rules (Server-Authoritative Transactions)

- **Save resource with reminder:** Reminder is validated and resolved **before** `INSERT INTO app.resources`, then inserted inside the same transaction. Invalid/past/DST/stale-timezone reminders leave zero partial resource rows.
- **Mark reviewed:** Sets `progress_status = 'reviewed'`, preserves active future reminders.
- **Mark completed:** Sets `progress_status = 'completed'`, atomically transitions any active reminder to `completed`.
- **Mark unreviewed:** Resets progress columns; never resurrects completed reminders.
- **Archive (single & bulk):** Atomically transitions any active reminder to `cancelled` in the same transaction.
- **Restore (single & bulk):** Never silently recreates cancelled reminders.
- **Update URL:** Preserves any manually scheduled active reminder untouched.
- **Delete resource (single & bulk):** Composite FK `ON DELETE CASCADE` removes dependent reminders cleanly.
- **Delete account:** `ON DELETE CASCADE` removes all owned reminders cleanly.

## Concurrency Guarantees

- Concurrent reminder creation for the same resource serialises on `lockOwner` + `app.resources FOR UPDATE` and is backed by `uq_reminders_resource_active` (exactly one `201`, other `409 REMINDER_ALREADY_EXISTS`).
- Concurrent reschedule/snooze/cancel/complete use `expectedVersion` (`409 REMINDER_VERSION_CONFLICT` or `409 REMINDER_TERMINAL`).
- Temporary PostgreSQL lock-contention SQL states (`55P03`, `40P01`) return `503` with `Retry-After: 1` rather than generic `500`.
