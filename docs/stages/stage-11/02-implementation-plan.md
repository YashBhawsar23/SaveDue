# Stage 11 — Implementation Plan

1. **Shared domain & validation (`packages/shared`):**
   - `reminders.ts`: pure browser-safe UTC/IANA conversion, DST gap/overlap handling, snooze presets, bounds, overdue/terminal helpers, AI deadline eligibility helper (`getEligibleAiDeadlineDate`).
   - `reminders-schemas.ts`: strict Zod schemas for create/reschedule/snooze/action/list/AI provenance and `resourceProgressStatusSchema`.
   - Extend `search-validation.ts` with `reminder-asc` sort (keeping `newest` default).
   - Extend `resources.ts` with optional `reminder` on create, `progressStatus` on update, and `progressStatus` / `reviewedAt` / `completedAt` / `activeReminder` on resource responses.
2. **Database migration (`packages/database`):**
   - Additive reversible `0013_reminders_and_resource_lifecycle.sql` advancing `foundation_metadata.stage_version` to `stage-11`.
   - `app.reminders` with composite owner FK, partial unique active-reminder index, scheduling/dispatch indexes, `ENABLE`/`FORCE` RLS, app-only DML grants (zero worker access).
3. **Repositories & API (`packages/database`, `apps/api`):**
   - `reminders-repo.ts`: CRUD, snooze, terminal transitions, bounded upcoming/overdue lists, authoritative AI deadline provenance verification.
   - `resources-repo.ts` & `organisation-repo.ts`: atomic create-with-reminder, `reviewed`/`completed`/`unreviewed` progress, archive/bulk-archive cancellation, URL-edit preservation, `reminder-asc` keyset sorting.
   - `reminders-routes.ts`: `/api/reminders` and `/api/resources/:resourceId/reminder*` with auth, CSRF, rate limits, `no-store`.
4. **Frontend (`apps/web`):**
   - `ReminderFormFields.tsx`, `ResourceReminderCard.tsx`, `RemindersPage.tsx`, `SaveResourcePage.tsx`, `ResourceDetailPage.tsx`, `EnrichmentPanel.tsx`, `LibraryPage.tsx`, `AppShell.tsx`, `App.tsx`.
5. **Testing & verification:**
   - Unit tests (`packages/shared/src/reminders.test.ts`, `apps/web/src/stage11.test.tsx`).
   - Live PostgreSQL 18.6 integration tests (`apps/api/src/reminders.integration.test.ts`).
   - Playwright + axe E2E (`tests/e2e/stage11.spec.ts`).
   - Full verification gates, fresh/upgrade/down-up migration checks, review archive generation.
