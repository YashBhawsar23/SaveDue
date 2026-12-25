# Stage 12 — Implementation Plan

1. **Schema & security boundary (`0014_notifications_and_delivery.sql`):**
   - Extend `app.user_preferences` with `in_app_reminders_enabled` (default `true`), `email_reminders_enabled` (default `false` opt-in), and scoped SHA-256 unsubscribe token hash/expiry.
   - Create `app.notifications`, `app.notification_deliveries`, and `app.email_delivery_quotas` with `ENABLE` + `FORCE ROW LEVEL SECURITY` and least-privilege grants.
   - Provide pinned (`search_path = pg_catalog, app`), non-`PUBLIC` `SECURITY DEFINER` RPCs for worker discovery, in-app delivery, email reservation/finalisation, quota cleanup, and public unsubscribe lookup/confirm.
   - Add explicit migrator-only RLS policies (`TO <migrator_role>`) so `FORCE RLS` allows `SECURITY DEFINER` RPC execution without opening table access to `app` or `worker` roles.
   - Update `scripts/db-bootstrap-roles.mjs` for idempotent reruns.
2. **Shared contracts (`packages/shared`):**
   - `notifications.ts` (job types, occurrence key helper, plain-text sanitiser, privacy-conscious template, unsubscribe token check).
   - `notifications-schemas.ts` (strict Zod DTOs and query/body validators).
3. **Database repositories (`packages/database`):**
   - `notifications-repo.ts` (app runtime queries + bounded worker RPC wrappers).
   - Advance default readiness marker to `stage-12`.
4. **Email delivery & worker (`apps/worker`):**
   - `notifications/config.ts`, `notifications/email-adapter.ts` (`disabled`, `memory`, `local-outbox`, `brevo`), `notifications/handler.ts`.
   - Integrate bounded due-reminder discovery into `batch`, `dispatch`, and `continuous` modes, plus quota cleanup into `cleanup`.
5. **API routes (`apps/api`):**
   - `notifications-routes.ts` (7 authenticated + 2 confirmation-gated public unsubscribe endpoints), registered via `resources-routes.ts`.
6. **Frontend (`apps/web`):**
   - `notifications-api.ts`, `NotificationPreferencesCard.tsx`, `NotificationsPage.tsx`, `UnsubscribePage.tsx`, `AppShell.tsx` nav badge with bounded visibility-aware polling, `App.tsx` route wiring.
7. **Verification & handover:**
   - Unit, component, real PostgreSQL `18.6` integration (×5 consecutive repeats), fresh-from-zero migration drill, grants/`FORCE RLS`/`SECURITY DEFINER` verification, 100/1,000-reminder benchmarks, Playwright E2E + axe, full pipeline, and review archive.
