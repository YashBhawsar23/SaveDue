# Stage 11-R — Independent Review Remediation Report

- **Branch:** `feature-testing` (base `720b6f58a8763819a529c57a323e83f6178115b6`, approved Stage 10 `origin/main`, PR #10)
- **Runtime:** Node.js `26.15.1`, npm `11.21.3`, PostgreSQL `18.6`
- **Previous archive preserved:** `F:\saved-resources-stage-11-review.zip` (`3,147,186` bytes, `474` entries, SHA-256 `bfca0e3e9568e6604473968a0bc21c4a65244251f22af53c5326566efae27275`)
- **Migrations:** `0001`–`0012` untouched; `0013_reminders_and_resource_lifecycle.sql` unchanged (no schema change required)
- **Dependencies:** Zero new dependencies; `package-lock.json` unchanged

## 1. Remediated Findings

### FIX-S11R-01 — Stale timezone scheduling (HIGH)

- **Root cause:** `validateReminderDraftForSubmit()` and `ReminderFormFields.tsx` could fall back to the live `accountTimezone` when a draft had been composed in a prior timezone, silently shifting wall-clock schedules (e.g., `2030-01-15 09:00` shifting by `5h 30m` between `Asia/Kolkata` and `UTC`). Server schemas also treated `expectedTimezone` as optional on wall-clock mutations.
- **Pre-fix reproduction:** Verified via isolated scratch script `repro-s11r.mjs` against real `resolveLocalDateTimeToUtc()`:
  - `S11R-01_SHIFT={"istUtc":"2030-01-15T03:30:00.000Z","utcUtc":"2030-01-15T09:00:00.000Z","shiftMs":19800000}` (`5h 30m` silent shift).
- **Fixes applied:**
  - `packages/shared/src/reminders-schemas.ts`: Made `expectedTimezone` **required** on `reminderScheduleInputSchema` (create, update, save-with-reminder) and on `snoozeReminderRequestSchema` for `mode: "tomorrow"` and `mode: "custom"`. Explicitly rejects `expectedTimezone`, `disambiguation`, and `expectedOffsetMinutes` on relative `15m` / `1h` snoozes.
  - `packages/database/src/user-preferences.ts`: `updateUserTimezone()` acquires `SET LOCAL lock_timeout = '5000ms'` and the canonical `app.users WHERE id = $1 FOR UPDATE` owner lock before upserting `app.user_preferences` with `updated_at = clock_timestamp()`.
  - `packages/database/src/reminders-repo.ts`: Keeps relative `15m` / `1h` snoozes strictly timezone-independent (preserving original `scheduled_timezone` provenance) and requires `expectedTimezone === accountTimezone` for `tomorrow` / `custom`.
  - `packages/database/src/resources-repo.ts`: Requires exact `input.reminder.expectedTimezone === accountTimezone` during atomic save-with-reminder.
  - `apps/web/src/components/reminders/reminder-form-utils.ts`: Added `rebindReminderDraftTimezone()` (clears prior `disambiguation` / `expectedOffsetMinutes`) and `isDraftTimezoneMismatch()`. `validateReminderDraftForSubmit()` returns `{ ok: false, reason: "timezone_changed", ... }` when `draft.expectedTimezone !== accountTimezone` and resolves strictly in `draft.expectedTimezone`.
  - `apps/web/src/components/reminders/ReminderFormFields.tsx`: Previews strictly in `draft.expectedTimezone`, never overwrites it on date/time/DST edits, and displays a warning `Alert` with an explicit `"Use ${accountTimezone} and review"` button calling `rebindReminderDraftTimezone()` while preserving `"Clear reminder"`.
  - `apps/web/src/pages/RemindersPage.tsx`: Captures `expectedTimezone: effectiveTimezone` at click time for `tomorrow` snooze.

### FIX-S11R-02 — Stale authoritative transaction clock (HIGH)

- **Root cause:** `now()` in PostgreSQL remains frozen at transaction start, so waiting behind a row lock (such as `app.users FOR UPDATE`) leaves `now()` stale for past-time bound checks and relative snooze calculation.
- **Pre-fix reproduction:** Verified via `repro-s11r.mjs` against real PostgreSQL `18.6` lock contention:
  - `S11R-02_CLOCK_DRIFT={"startNow":"2026-12-25T18:34:35.593Z","afterWaitNow":"2026-12-25T18:34:35.593Z","afterWaitClock":"2026-12-25T18:34:36.827Z","staleDriftMs":1234}` (`1,234 ms` frozen `now()` drift).
- **Fixes applied:**
  - `packages/database/src/reminders-repo.ts`: `readAuthoritativeNowTx()` now reads `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts`. `createReminderForResource()` re-reads `readAuthoritativeNowTx()` and re-validates `validateReminderBounds()` right before insert (covering AI provenance lookup time as well).
  - `packages/database/src/resources-repo.ts`: `createResource()` reminder validation reads `SELECT date_trunc('milliseconds', clock_timestamp()) AS now_ts` after `lockOwner()`.
  - `packages/database/src/user-preferences.ts`: `updateUserTimezone()` writes `updated_at = clock_timestamp()`.

### FIX-S11R-03 — Stale cancellation confirmation dialog (MEDIUM)

- **Root cause:** `ResourceReminderCard.tsx` tracked cancellation confirmation with a bare boolean (`confirmCancel`), allowing a dialog opened on one reminder/version/resource/session to act on a different reminder after background refresh or navigation.
- **Fixes applied:**
  - `apps/web/src/components/resources/ResourceReminderCard.tsx`: Replaced boolean `confirmCancel` with a snapshot `{ resourceId, reminderId, version, sessionGeneration }`, derived `isCancelSnapshotValid`, `isCancelSnapshotStaleSameContext`, and `isEditSnapshotValid`, displayed a stale-confirmation notice when invalidated in the same resource/session context, and captured all mutation inputs (`resourceId`, `reminderId`, `version`, `expectedTimezone`, `capturedGen`) at click time across `snooze`, `complete`, `edit`, and `cancel`.

## 2. Deterministic Regression Coverage Added

- `packages/shared/src/reminders.test.ts`: Missing `expectedTimezone` fails on create/update/`custom`/`tomorrow`; timezone/DST fields rejected on relative `15m` snooze.
- `apps/web/src/stage11.test.tsx` (`6/6` tests passing):
  - `FIX-S11R-01`: Stale draft timezone rejected instead of substituting live `accountTimezone`; preview anchored to original draft timezone (`2030-01-15T03:30:00Z`); explicit `"Use UTC and review"` rebinds timezone and clears DST offset/disambiguation.
  - `FIX-S11R-03`: Cancel confirmation closes without sending a request on (a) replacement reminder, (b) same reminder version bump `1 -> 2`, (c) `resourceId` change, and (d) `sessionGeneration` change; unchanged reminder cancels with exact captured `{ reminderId, expectedVersion: 1 }`.
- `apps/api/src/reminders.integration.test.ts` (`8/8` tests passing, **5/5 consecutive runs**, zero hidden retries):
  - `FIX-S11R-01`: Missing `expectedTimezone` returns `400` on `POST /api/resources` (with reminder), `POST .../reminder`, `PATCH .../reminder`, and `POST .../reminder/snooze` (`tomorrow` and `custom`); relative snooze with timezone fields returns `400`; stale `tomorrow` snooze returns `409 TIMEZONE_CHANGED`; relative `15m` snooze succeeds without `expectedTimezone` after account timezone change and preserves original `scheduledTimezone`.
  - `FIX-S11R-02`: Real PostgreSQL `18.6` `app.users FOR UPDATE` lock held `1,600 ms` proves relative `15m` snooze computes `due_at` from post-lock `clock_timestamp()` (`dueMs - (preWaitMs + 15m) >= 1200ms`), followed by clean save-with-reminder and reschedule after lock release.

## 3. Complete Verification Pipeline Results

| Gate                               | Command                                                            | Result                  | Exact Output / Notes                                                                                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean install                      | `npm ci`                                                           | **PASS** (exit `0`)     | `406` packages added, `418` audited, `0` vulnerabilities                                                                                                                                                                    |
| Full check                         | `npm run check`                                                    | **PASS** (exit `0`)     | `prettier --check .` clean (formatted 4-line wrap in `apps/api/src/resources.integration.test.ts`), `eslint .` **0 errors / 0 warnings**, `typecheck` 5/5 workspaces, **37/37 files (299/299 tests)**, 5/5 workspace builds |
| Web bundle                         | `apps/web/dist/assets/index-DNngE7XG.js`                           | **PASS**                | `493.00 kB` raw / `137.33 kB` gzip                                                                                                                                                                                          |
| Web bundle leak scan               | `Select-String` across `apps/web/dist`                             | **CLEAN**               | `WEB_BUNDLE_LEAK_CHECK=CLEAN`                                                                                                                                                                                               |
| Coverage (default parallel)        | `npm run test:coverage`                                            | **Timing note**         | Unchanged `stage06r2.test.tsx` bulk-ops test exceeded default `5000ms` timeout under concurrent v8 instrumentation (`5143ms`); `stage09.test.tsx` also showed a timing-sensitive poll leak only during that contended run   |
| Coverage (standalone)              | `npx vitest run --coverage --maxWorkers=1`                         | **PASS** (exit `0`)     | **37/37 files (299/299 tests)** (`reminders-schemas.ts` `97.56%` stmts / `100%` funcs, `reminders.ts` `93.10%` stmts / `100%` funcs, `reminder-form-utils.ts` `81.25%` stmts / `100%` funcs)                                |
| Dependency audit                   | `npm audit --audit-level=low`                                      | **PASS** (exit `0`)     | `found 0 vulnerabilities`                                                                                                                                                                                                   |
| Stage 11-R PG repeats              | `reminders.integration.test.ts` × 5                                | **PASS**                | **5/5 consecutive runs × 8/8 tests**, zero flakes, zero hidden retries                                                                                                                                                      |
| Migrations status                  | `npm run db:status` & `npm run db:status:test`                     | **PASS** (exit `0`)     | `0001`–`0013` applied on both `saved_resources_dev` and `saved_resources_test`; `pending: []`                                                                                                                               |
| Full integration suite             | `npm run test:integration`                                         | **PASS** (exit `0`)     | **18/18 suites, 95/95 tests** against real PostgreSQL `18.6`                                                                                                                                                                |
| Worker CLI checks                  | `worker:smoke`, `worker:inspect`, `worker:batch`, `worker:cleanup` | **PASS** (all exit `0`) | Zero errors; queue stats all `0`                                                                                                                                                                                            |
| Playwright E2E + axe               | `npm run test:e2e`                                                 | **PASS** (exit `0`)     | **7/7 Chromium specs passed** (`auth`, `stage06` × 2, `stage07`, `stage09`, `stage10`, `stage11` `13.6s`)                                                                                                                   |
| Grants & RLS check                 | `s11r-grant-check.mjs`                                             | **PASS** (exit `0`)     | `stageVersion: "stage-11"`; `app.reminders` & `app.user_preferences` have `relrowsecurity: true`, `relforcerowsecurity: true`; `saved_resources_app` full DML (`true×4`); `saved_resources_worker` denied (`false×4`)       |
| Migrations `0001`–`0012` integrity | `git diff --stat -- packages/database/migrations/`                 | **UNCHANGED**           | Zero diffs                                                                                                                                                                                                                  |
| Historical screenshots             | `git checkout -- docs/stages/stage-{03,06,07}/screenshots`         | **PASS**                | Restored cleanly                                                                                                                                                                                                            |
| Whitespace check                   | `git diff --check` & `git diff --cached --check`                   | **PASS**                | Clean (CRLF warnings only)                                                                                                                                                                                                  |
| Local PostgreSQL shutdown          | `node scripts/pg-local.mjs stop`                                   | **PASS**                | Stopped cleanly on `127.0.0.1:55432`                                                                                                                                                                                        |

## 4. Known Limitations & Preserved Work

- **Concurrent v8 coverage timeout note:** Under default parallel `npm run test:coverage`, pre-existing unchanged `stage06r2.test.tsx` (`executes bulk category assign/clear...`) exceeded the `5000ms` test timeout; running `npx vitest run --coverage --maxWorkers=1` passed `37/37` files (`299/299` tests) cleanly with zero code or assertion changes. `stage09.test.tsx` does not call `cleanup()` in `afterEach`, which surfaced only during the initial contended coverage run and passed `3/3` standalone. Both pre-existing files are intentionally left unchanged to keep Stage 11-R narrowly scoped.
- **Direct minute-boundary lock-wait test:** `FIX-S11R-02` verifies post-lock `clock_timestamp()` directly on real PostgreSQL `18.6` via relative `15m` snooze (sub-second drift measurement `>= 1200ms` over a `1600ms` owner-lock hold) without waiting up to 58 seconds for a wall-clock minute rollover; `createResource()` and `rescheduleReminder()` share the exact `date_trunc('milliseconds', clock_timestamp())` SQL pattern after `lockOwner()`.
- **Remote GitHub Actions CI & live Groq API:** Pending commit/push approval and live API key respectively.
- **Preserved private-beta uncommitted work:** All pre-existing private-beta files and mixed-scope hunks remain intact and uncommitted (`render.yaml`, `docs/deployment/`, `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `scripts/{db-migrate-prod,measure-prod-memory}.mjs`, `apps/web/vite.config.ts` build hunk, `package.json`, `scripts/review-archive.mjs` `private-beta` branch, `.env.example`).

## 5. Changed / Added Files in Stage 11-R

- `packages/shared/src/reminders-schemas.ts`
- `packages/shared/src/reminders.test.ts`
- `packages/database/src/user-preferences.ts`
- `packages/database/src/reminders-repo.ts`
- `packages/database/src/resources-repo.ts`
- `apps/web/src/components/reminders/reminder-form-utils.ts`
- `apps/web/src/components/reminders/ReminderFormFields.tsx`
- `apps/web/src/components/resources/ResourceReminderCard.tsx`
- `apps/web/src/pages/RemindersPage.tsx`
- `apps/web/src/stage11.test.tsx`
- `apps/api/src/reminders.integration.test.ts`
- `apps/api/src/resources.integration.test.ts` (Prettier line-wrap only)
- `scripts/review-archive.mjs` (`--stage 11-r` support)
- `docs/stages/stage-11/05-timezone-and-calendar-correctness.md`
- `docs/stages/stage-11/10-verification-report.md`
- `docs/stages/stage-11/11-requirements-traceability.md`
- `docs/stages/stage-11/12-known-issues-and-handover.md`
- `docs/stages/stage-11/13-independent-review-remediation.md`

## 6. Readiness Classification

**READY FOR INDEPENDENT STAGE 11-R REVIEW**

Stopped at the independent-review gate. No commit, push, merge, deployment, or Stage 12 work performed.
