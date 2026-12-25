# Stage 12-R — Independent Review Remediation Report

Remediation of all six findings from the independent review of Stage 12 (`F:\saved-resources-stage-12-review.zip`). Architecture, UI, historical migrations `0001`–`0013`, Stage 01–11 behaviour, zero-cost constraints (`NFR-COST-001`), and uncommitted private-beta deployment files were preserved intact.

## 1. Pre-Fix Reproduction Evidence

Executed via scratch script `repro-s12r.mjs` against the pre-remediation Stage 12 build:

- **FIX-S12R-06 (canary URL + token leaked into email):**
  ```json
  {
    "subjectContainsCanary": true,
    "textContainsCanary": true,
    "subject": "[SaveDue] Reminder: Review https://private.example.invalid/doc?token=CANARY_S12R_SECRET"
  }
  ```
- **FIX-S12R-04 (`503 + Retry-After` treated as retryable; empty `200 {}` accepted):**
  ```json
  {
    "r503": {
      "outcome": "retryable_failure",
      "errorCode": "PROVIDER_SERVICE_UNAVAILABLE",
      "retryAfterMs": 60000
    },
    "r200EmptyObj": {
      "outcome": "accepted",
      "providerReference": null
    },
    "r201Valid": {
      "outcome": "accepted",
      "providerReference": "<ok-1@brevo>"
    }
  }
  ```

## 2. Remediations Applied

### FIX-S12R-01 — Discovery Lock-Order Inversion (HIGH)

- **Root cause:** `app.discover_due_reminders()` previously acquired `FOR UPDATE OF r SKIP LOCKED` on `app.reminders` before inserting/locking FK parent rows (`users`, `resources`, `deliveries`, `background_jobs`), creating a deadlock inversion risk against domain mutations.
- **Fix (`packages/database/migrations/0014_notifications_and_delivery.sql`):** Rewrote `discover_due_reminders()` into a two-phase algorithm:
  1. Phase 1 performs a bounded non-locking candidate read (`LIMIT` `1`–`200`).
  2. Phase 2 sorts candidates globally by `(user_id, resource_id, reminder_id)` and acquires `FOR UPDATE SKIP LOCKED` strictly in canonical order: `app.users -> app.resources -> app.reminders -> app.notification_deliveries -> app.background_jobs`.
- Never suppresses PostgreSQL `40P01`.
- **Verification:** `FIX-S12R-01` concurrent live PostgreSQL test runs two parallel `discoverDueReminders()` calls alongside reschedule, cancel, and archive mutations across 5/5 consecutive repeats with zero deadlocks and zero duplicate occurrences.

### FIX-S12R-02 — Complete Delivery Identity & Deadline Fencing (HIGH)

- **Root cause:** Delivery RPCs did not bind all fields between job row, job payload, and delivery row; `finalize_email_delivery()` did not lock and revalidate job lease expiry after waiting on locks; `withNotificationTx()` inflated small remaining budgets to `250ms` instead of reusing Stage 08 monotonic deadlines.
- **Fix:**
  - `app.deliver_in_app_notification()` and `app.reserve_email_delivery()` validate exact binding across `job_type`, `payload` (`channel`, `deliveryId`, `reminderId`, `reminderVersion`, `dueAtEpochMs`), locked delivery row, `active_job_id`, reminder row, and active job lease (`running`, `lease_token`, `lease_owner`, `lease_expires_at > clock_timestamp()`). Mismatches return `identity_mismatch` and handlers throw `PermanentJobError`.
  - `app.reserve_email_delivery()` revalidates lease expiry via a separate `v_job_recheck` record after quota lock waits (preserving `v_job.user_id` / `v_user.id`).
  - `app.finalize_email_delivery()` locks `notification_deliveries` then `background_jobs` (matching canonical relative order) and revalidates `running`, `lease_token`, `lease_owner`, and `lease_expires_at > clock_timestamp()` with a fresh post-lock clock.
  - Replaced `withNotificationTx()` in `packages/database/src/notifications-repo.ts` with Stage 08 `withDeadlineTransaction()` from `packages/database/src/jobs-repo.ts` across all worker RPCs, passing `ctx.deadlineMs`, `ctx.nowMs`, and `ctx.signal` directly from `apps/worker/src/notifications/handler.ts`.
  - Handler checks `ctx.signal.aborted` and `ctx.assertLeaseHeld()` immediately before `deps.adapter.send()`.
- **Verification:** `FIX-S12R-02` live PG tests verify mismatched `deliveryId`/`reminderId`/`reminderVersion`/`dueAtEpochMs` return `identity_mismatch`, pre-expired monotonic deadlines and aborted signals throw `QueueOperationDeadlineError` without executing SQL, expired leases block `finalize_email_delivery()`, and abandoned `processing` rows reconcile to `ambiguous`.

### FIX-S12R-03 — Stranded Deliveries & Quota Deferral (HIGH)

- **Root cause:** Quota hits threw `TransientJobError` which consumed queue retry attempts; missing/terminal jobs could leave non-terminal deliveries stranded; final-attempt crash-after-reserve had no reconciliation path.
- **Fix:**
  - Added `"quota_deferred"` to `DELIVERY_STATUSES` and `app.notification_deliveries.status` `CHECK` constraint (with index `ix_notif_deliveries_reconcile`).
  - On quota exhaustion, `reserve_email_delivery()` sets `status = 'quota_deferred'` with `next_attempt_at` at quota window rollover without incrementing `attempt_count`, returning `retryAfterMs`.
  - `apps/worker/src/notifications/handler.ts` returns cleanly on `quota_limited` so the queue job finishes without burning retries.
  - Added bounded Part A reconciliation in `discover_due_reminders()`:
    - Abandoned `processing` deliveries with missing/terminal/expired jobs transition to `ambiguous` (`WORKER_CRASH_AFTER_RESERVE`) — even on the final job attempt.
    - Due `pending`, `retryable_failure`, and `quota_deferred` rows with missing/terminal jobs enqueue a fenced replacement job using `requeue_seq` (capped at `1000`).
    - When `p_email_enabled = false`, email rows remain intact instead of failing dead.
- **Verification:** `FIX-S12R-03` live PG test exercises `perUserDailyLimit = 1`, verifies `quota_deferred` with `attempt_count = 0`, confirms transport-disabled preservation, advances window rollover, confirms replacement job delivery once, and confirms terminal job cleanup produces zero duplicates.

### FIX-S12R-04 — Provider Outcome Classification & Body Disposal (HIGH)

- **Root cause:** `503` with `Retry-After` was treated as retryable despite possible upstream relay acceptance; `2xx` responses with empty/missing `messageId` were accepted; unused response bodies were not cancelled; unsupported `List-Unsubscribe-Post: List-Unsubscribe=One-Click` header was sent.
- **Fix (`apps/worker/src/notifications/email-adapter.ts`):**
  - **All** `5xx` responses (including `503` with `Retry-After`) classify as `ambiguous`.
  - `2xx` responses require a parsed JSON object with a non-empty sanitised string `messageId`; otherwise classify as `ambiguous` (`PROVIDER_MISSING_MESSAGE_ID`).
  - Non-2xx, redirect, and oversized response bodies are disposed via `response.body?.cancel().catch(() => {})`.
  - Removed unsupported `List-Unsubscribe-Post: List-Unsubscribe=One-Click` header (retaining `List-Unsubscribe: <unsubscribeUrl>`).
- **Verification:** `apps/worker/src/notifications/email-adapter.test.ts` asserts exact classifications for `503 + Retry-After: 60`, `200 + {}`, `200 + { messageId: "   \r\n" }`, `201 + valid messageId`, body stream cancellation on `429` and `503`, and absence of `List-Unsubscribe-Post`.

### FIX-S12R-05 — Multi-Token Scoped Unsubscribe & Preference Serialization (HIGH)

- **Root cause:** Storing a single `email_unsubscribe_token_hash` column on `app.user_preferences` overwrote and broke prior legitimate emails' unsubscribe links whenever a subsequent email was sent; `confirm_email_unsubscribe_token()` did not lock in canonical owner order; re-opting in did not revoke prior tokens.
- **Fix:**
  - Replaced single-column hash with dedicated table `app.email_unsubscribe_tokens` (`FORCE ROW LEVEL SECURITY`, zero direct `app`/`worker` access, migrator-only policy mirrored in `scripts/db-bootstrap-roles.mjs`).
  - `reserve_email_delivery()` inserts a new hashed token row without overwriting prior active tokens.
  - `confirm_email_unsubscribe_token()` locks canonically (`users -> user_preferences -> email_unsubscribe_tokens`) and keeps `revoked_at NULL` so repeated clicks while still opted out remain idempotent.
  - `updateNotificationPreferences()` checks current consent under `lockOwner` and invokes `app.revoke_user_unsubscribe_tokens(user_id)` whenever `emailRemindersEnabled` actually transitions (opt-out or renewed opt-in), ensuring old email links cannot disable a renewed subscription.
  - Added bounded `app.cleanup_expired_unsubscribe_tokens(batch_size)` RPC wired into `worker:cleanup` (`deletedUnsubTokens`).
- **Verification:** `FIX-S12R-05` live PG test verifies two emails yield two simultaneously valid links, repeated confirm before re-opt-in stays idempotent, re-opt-in revokes both prior tokens (`400` on old clicks, subscription stays ON), and role boundaries enforce `42501`.

### FIX-S12R-06 — Privacy-Preserving Email Content & Strict Origin Validation (MEDIUM)

- **Root cause:** `buildReminderEmailTemplate()` included user-entered `displayTitle` in email subject and body, leaking URLs/tokens placed in resource titles.
- **Fix (`packages/shared/src/notifications.ts`, `apps/worker/src/notifications/config.ts`, `apps/worker/src/notifications/handler.ts`, `packages/database/src/notifications-repo.ts`):**
  - `buildReminderEmailTemplate()` is now generic by default (`[SaveDue] You have a reminder due`), removing `displayTitle` entirely from template input and `ReserveEmailDeliveryResult`.
  - Saved titles remain preserved strictly inside the authenticated in-app notification inbox.
  - Added `validateTrustedAppOrigin()` rejecting userinfo, non-root paths, query strings, fragments, and non-HTTP(S) schemes; wired into `loadNotificationWorkerConfig()` and `buildReminderEmailTemplate()`.
- **Verification:** `packages/shared/src/notifications.test.ts`, `apps/worker/src/notifications/email-adapter.test.ts`, and `FIX-S12R-06` live PG test confirm canary URL+token survives strictly in-app and never appears in rendered email subject/text.

## 3. Additional Fixes Caught During Self-Review

1. Added `d.attempt_count` to `SELECT ... INTO v_del` in `app.deliver_in_app_notification()`.
2. Replaced `v_job_row record` with typed scalar variables (`v_has_job`, `v_job_status`, `v_job_lease_expires`) in `app.discover_due_reminders()` Part A to avoid unassigned-record errors when `active_job_id IS NULL`.
3. Looked up existing job ID on `ON CONFLICT` in `discover_due_reminders()` Part A before setting `active_job_id`.
4. Refined `updateNotificationPreferences()` to revoke tokens strictly when `emailRemindersEnabled` transitions (`!== currentEmailEnabled`) under owner lock.

## 4. Verification Summary

- **Fresh-from-zero DB drill (`saved_resources_s12_fresh`):** `0001`–`0014` up (`stage-12`) → down `0014` (`stage-11`) → re-up `0014` (`stage-12`).
- **Role bootstrap × 2:** Both `npm run db:bootstrap-roles` runs exited `0` and preserved `FORCE RLS`, narrowed table/function grants, and all 9 `SECURITY DEFINER` RPCs (`prosecdef = true`, `search_path = pg_catalog, app`, `PUBLIC` revoked).
- **Stage 12-R PG repeats:** `notifications.integration.test.ts` **5/5 consecutive runs × 9/9 tests**, zero flakes, zero `40P01`.
- **Full uninterrupted final pipeline (`ALL_GATES_PASSED`):**
  - `npm ci`: exit `0`, `0` vulnerabilities.
  - `npm run check`: **40/40 unit files (309/309 tests)**, Prettier clean, ESLint `0` errors / `0` warnings, typecheck `5/5`, build `5/5`.
  - Standalone coverage (`npx vitest run --coverage --maxWorkers=1`): **40/40 files (309/309 tests)**.
  - `npm audit --audit-level=low`: `found 0 vulnerabilities`.
  - Web bundle leak scan: `WEB_BUNDLE_LEAK_CHECK=CLEAN` (`508.18 kB` raw / `140.47 kB` gzip).
  - `npm run db:status` / `db:status:test`: `0001`–`0014` applied, `pending: []`.
  - `npm run test:integration`: **19/19 suites, 104/104 tests**.
  - Worker CLI modes: `smoke`, `inspect`, `batch`, `--mode=dispatch`, `cleanup` (`deletedUnsubTokens: 0`, `deletedEmailQuotas: 0`) all exited `0`.
  - `npm run test:e2e`: **8/8 Playwright specs passed** in one uninterrupted run (`2.3m`).
  - Historical screenshots restored cleanly; `git diff --check` & `git diff --cached --check` passed.
  - Isolated local PostgreSQL stopped cleanly.

## 5. Benchmarks & Known Trade-offs

- **100 reminders:** `52.08 ms` discovery (`2` batches), `0` duplicates, unread `0.280 ms`, list `2.777 ms`, RSS `65.8 MB`.
- **1,000 reminders:** `5384.03 ms` discovery (`7` batches, ~`769 ms`/batch), `0` duplicates, unread `0.329 ms`, list `113.148 ms`, RSS `84.4 MB` (`< 17%` of 512 MB free-tier target).
- Discovery latency rose from `966.93 ms` (Stage 12) to `5384.03 ms` (Stage 12-R) due to two-phase canonical `users -> resources -> reminders` locking + Part A reconciliation + un-`ANALYZE`d burst inserts; canonical lock order is retained intentionally to guarantee deadlock immunity against concurrent domain mutations.

## 6. Readiness Classification

**READY FOR INDEPENDENT STAGE 12-R REVIEW** — no commit, push, merge, deployment, or Stage 13 work performed.
