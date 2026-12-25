# Stage 12 / 12-R — Durable Dispatch and Idempotency

## 1. Two-Phase Due-Reminder Discovery & Reconciliation

- Part A reconciles stranded non-terminal deliveries (`ix_notif_deliveries_reconcile`):
  - Abandoned `processing` rows (missing/terminal/expired job, including final attempt) transition to `ambiguous` (`WORKER_CRASH_AFTER_RESERVE`).
  - Due `pending`, `retryable_failure`, and `quota_deferred` rows with missing/terminal jobs enqueue a replacement fenced job using `requeue_seq` (capped at `1000`).
  - Email rows are preserved intact while `p_email_enabled = false`.
- Part B discovers brand-new due reminders in two phases:
  1. Non-locking candidate read ordered by `due_at ASC`, bounded by `LIMIT` `1`–`200` (default `50`).
  2. Global canonical sort `(user_id, resource_id, reminder_id)` followed by `FOR UPDATE SKIP LOCKED` in canonical order (`users -> resources -> reminders -> delivery -> jobs`).
- Excludes occurrences already present in `app.notification_deliveries` for that channel (unless `status = 'suppressed' AND reminder_version < r.version`), ensuring no starvation, no duplicate rediscovery, and full survival across `background_jobs` retention cleanup.

## 2. Occurrence Identity & Exact Binding

- Standard format: `reminder:<reminder_id>:<due_at_epoch_ms>:<channel>`.
- Replacement jobs use `:r<requeue_seq>` (and reopened suppressed occurrences use `:v<version>:r<requeue_seq>`).
- Every queued payload holds only `{ reminderId, reminderVersion, dueAtEpochMs, channel, deliveryId }` — zero emails, URLs, private notes, or titles.
- Worker RPCs enforce exact identity matching across job row, job payload, delivery row, `active_job_id`, reminder, version, `due_at`, channel, and `processing_fence_token`; mismatches return `identity_mismatch` and halt permanently.

## 3. Reschedule, Snooze, Stale Suppression & Deadlines

- Changed, cancelled, completed, archived, or deleted items are suppressed before notification creation or outbound email.
- All worker RPCs reuse Stage 08 `withDeadlineTransaction()` with exact monotonic `{ deadlineMs, nowMs, signal }` budgets (never inflated to `250ms`).
- Fresh clock evaluation reads `date_trunc('milliseconds', clock_timestamp())` **after** acquiring domain row locks and again after quota lock waits.

## 4. Missed Intervals and Crash Recovery

- Both `worker:batch` and `worker:dispatch` run bounded `discoverDueReminders()` before claiming jobs.
- Crashes after `reserve_email_delivery()` commits `status = 'processing'` are reconciled to `ambiguous` (`WORKER_CRASH_AFTER_RESERVE`) and never blindly retried.
