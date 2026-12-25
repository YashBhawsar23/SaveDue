# Stage 12-R2 — Final Reliability and Authorization Corrections

Targeted remediation of the three remaining findings from the independent review of `saved-resources-stage-12-r-review.zip`. Architecture, UI, historical migrations `0001`–`0013`, Stage 01–11 functionality, zero-cost constraints (`NFR-COST-001`), Stage 12-R fixes, and uncommitted private-beta deployment changes were preserved intact.

## 1. Pre-Fix Reproduction Evidence

Executed via `repro-s12r2.mjs` against the unmodified Stage 12-R build on real PostgreSQL `18.6` with the actual restricted database roles (`saved_resources_test_app` / `saved_resources_test_worker`):

- **FIX-S12R2-01 (missing & empty `app.current_user_id` allowed token revocation):**
  ```json
  {
    "repro01": {
      "missingCtxResult": { "threw": false, "revoked": 1 },
      "emptyCtxResult": { "threw": false, "revoked": 1 }
    }
  }
  ```
- **FIX-S12R2-02 (attempt cap bypassed & future `next_attempt_at` ignored at reservation):**
  ```json
  {
    "repro02": {
      "outcome": "reserved",
      "afterCap": { "status": "processing", "attempt_count": 3, "max_attempts": 2 }
    }
  }
  ```
- **FIX-S12R2-03 (earlier-sorting stranded email starved stranded in-app recovery with `batchSize = 1`):**
  ```json
  {
    "repro03": {
      "sweep1": { "discoveredInApp": 1, "discoveredEmail": 0, "reopenedSuppressed": 0 },
      "sweep2": { "discoveredInApp": 1, "discoveredEmail": 0, "reopenedSuppressed": 0 },
      "inAppRequeueSeq": 0
    }
  }
  ```
  (`discoveredInApp: 1` came from Part B; the stranded in-app row stayed at `requeue_seq: 0` across both sweeps.)

## 2. Corrective Changes

### FIX-S12R2-01 — Fail-Closed Unsubscribe Authorization (HIGH)

- **Root cause:** `app.revoke_user_unsubscribe_tokens(p_user_id)` used `p_user_id <> NULLIF(current_setting('app.current_user_id', true), '')`. When `app.current_user_id` was unset or empty, SQL three-valued logic evaluated `p_user_id <> NULL` to `NULL` rather than `TRUE`, allowing execution to proceed inside a `SECURITY DEFINER` function.
- **Fix (`packages/database/migrations/0014_notifications_and_delivery.sql`):**
  - Derived `v_current_uid text := NULLIF(btrim(COALESCE(current_setting('app.current_user_id', true), '')), '')`.
  - Explicitly rejects missing, empty, whitespace, `NULL`, or mismatched contexts using `IS DISTINCT FROM`, raising SQLSTATE `42501`.
  - Scopes the `UPDATE` strictly to `WHERE user_id = v_current_uid AND revoked_at IS NULL`.
  - Database grants remain unchanged (`worker` and `PUBLIC` denied).
- **Regression:** `FIX-S12R2-01` in `apps/api/src/notifications.integration.test.ts` proves missing/empty/whitespace contexts, cross-user attempts, `NULL`, and `''` all raise `42501` and leave all target tokens unrevoked, while owner-scoped revocation succeeds and `worker`/`PUBLIC` remain denied.

### FIX-S12R2-02 — Durable Email Attempt Cap and Retry Timing (MEDIUM-HIGH)

- **Root cause:** `app.reserve_email_delivery()` did not enforce `attempt_count < max_attempts` or `next_attempt_at <= clock_timestamp()` under the locked delivery row, and `app.finalize_email_delivery()` left final definitive `retryable_failure` rows retryable.
- **Fix:**
  - `app.reserve_email_delivery()` (`0014`):
    - Enforces `v_del.attempt_count >= v_del.max_attempts` under the locked delivery row **before** suppression, quota checks, unsubscribe token creation, or outbound send — transitioning to `permanent_failure` (`MAX_ATTEMPTS_EXHAUSTED`) and returning `'max_attempts_exhausted'`.
    - Runs suppression checks (`RESOURCE_INACTIVE`, `REMINDER_NOT_ACTIVE`, `REMINDER_CHANGED`, `PREFERENCE_DISABLED`, `EMAIL_UNVERIFIED`) so opted-out/stale retries terminate promptly.
    - Enforces `v_del.next_attempt_at > v_now` for `pending`, `retryable_failure`, and `quota_deferred` **before** quota checks, unsubscribe token creation, or outbound send — returning `'retry_not_due'` with `retryAfterMs` (`RETRY_NOT_DUE_YET` / `QUOTA_DEFERRED_NOT_DUE`).
  - `app.finalize_email_delivery()` (`0014`): fetches `attempt_count, max_attempts` and transitions a final definitive `retryable_failure` (`attempt_count >= max_attempts`) immediately to `permanent_failure` with `next_attempt_at = NULL`, while preserving `ambiguous` strictly unchanged.
  - `app.discover_due_reminders()` Part A (`0014`): enforces `v_existing.attempt_count >= v_existing.max_attempts` uniformly (pure quota deferrals never increment `attempt_count`).
  - `packages/database/src/notifications-repo.ts`: added `max_attempts_exhausted` and `retry_not_due` variants to `ReserveEmailDeliveryResult`.
  - `apps/worker/src/notifications/handler.ts`: throws `PermanentJobError` on `max_attempts_exhausted` and on final definitive `retryable_failure`; returns cleanly on `QUOTA_DEFERRED_NOT_DUE`; throws `TransientJobError` with `retryAfterMs` on `RETRY_NOT_DUE_YET` (zero outbound requests in all premature/exhausted paths).
- **Regressions:** `FIX-S12R2-02` in `apps/api/src/notifications.integration.test.ts` and `apps/worker/src/notifications/handler.test.ts`.

### FIX-S12R2-03 — Reconciliation Fairness With Disabled Email Transport (MEDIUM)

- **Root cause:** Part A of `app.discover_due_reminders()` included non-processing stranded `email` deliveries before `LIMIT v_limit` even when `p_email_enabled = false`, allowing disabled email rows to starve stranded `in_app` recovery.
- **Fix (`0014`):** Filtered non-processing Part A branches with `(d.channel = 'in_app' OR p_email_enabled = true)` **before** `LIMIT v_limit`, while keeping `d.status = 'processing'` unfiltered for both channels so abandoned processing emails still reconcile immediately to `ambiguous`.
- **Regression:** `FIX-S12R2-03` in `apps/api/src/notifications.integration.test.ts` verifies with `batchSize = 1` and `emailEnabled = false` that abandoned `processing` emails reconcile to `ambiguous`, earlier-sorting disabled email rows do not starve stranded `in_app` recovery (`requeue_seq` becomes `1`), disabled email rows remain preserved intact, re-enabling email transport recovers them (`discoveredEmail: 2`), and repeated sweeps produce zero duplicates.

## 3. Pre-Existing Test-Teardown Bug Discovered & Fixed

During the full `npm run test:integration` run, `packages/database/src/jobs.integration.test.ts` intermittently saw leftover `succeeded` jobs (`5` then `2`) because `tests/support/verified-test-db.ts` executes `closeResources()` before `destructiveCleanup()` and swallows teardown errors. Four suites closed `migPool` inside `closeResources()` while their `clearData()` queried `migPool`:

- `apps/api/src/notifications.integration.test.ts`
- `apps/api/src/stage10r2.integration.test.ts`
- `apps/api/src/stage10r.integration.test.ts`
- `apps/api/src/reminders.integration.test.ts`

Moved `if (migPool) await closeDatabasePool(migPool);` immediately after `await dbGuard.cleanup(...)` in all four files. Verified `AFTER_S10R2_COUNT=0` and all `19/19` integration suites (`107/107` tests) passing cleanly.

## 4. Verification Results

- **Fresh-from-zero DB drill (`saved_resources_s12_fresh`):** `0001`–`0014` up (`stage-12`) → down `0014` (`stage-11`) → re-up `0014` (`stage-12`).
- **Role bootstrap & grants (`s12-fresh-and-grants.mjs`):** All 5 Stage 12 tables verified `FORCE RLS`; all 9 `SECURITY DEFINER` RPCs verified `prosecdef = true`, `search_path = pg_catalog, app`, `PUBLIC` revoked.
- **Targeted Stage 12-R2 PG repeats:** `notifications.integration.test.ts` **5/5 consecutive runs × 12/12 tests**, zero flakes, zero `40P01`.
- **Full verification gates:**
  - `npm run check` (including Prettier, ESLint, typecheck `5/5`, unit tests **41/41 files / 311/311 tests**, build `5/5`): **PASS**
  - `npm audit --audit-level=low`: **`found 0 vulnerabilities`**
  - Web bundle leak scan: **`WEB_BUNDLE_LEAK_CHECK=CLEAN`** (`508.18 kB` raw / `140.47 kB` gzip)
  - `npm run db:status` & `npm run db:status:test`: `0001`–`0014` applied, `pending: []` (`0001`–`0013` unchanged)
  - `npm run test:integration`: **19/19 suites, 107/107 tests PASS**
  - `npm run test:e2e`: **8/8 Playwright specs PASS (`2.3m`)**
  - Historical screenshots restored cleanly.
  - Final repository-wide `prettier --check .`, `eslint scripts/review-archive.mjs`, `git diff --check`, and `git diff --cached --check`: executed after all doc edits (results recorded in handover reply).

## 5. Remaining Limitations & Readiness Classification

- Remote GitHub Actions CI, hosted cron trigger, and live Brevo API delivery remain unverified pending explicit approval / provisioning.
- **Classification:** **`READY FOR INDEPENDENT STAGE 12-R2 REVIEW`** — no commit, push, merge, deployment, or Stage 13 work performed.
