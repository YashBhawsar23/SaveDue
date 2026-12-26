# Stage 13 — Implementation Plan

## 1. Objectives

Deliver Stage 13 (Dashboard and Integrated User Experience) as the final core MVP feature stage:

1. Dedicated `/app/dashboard` route set as the default authenticated landing destination when no explicit safe `returnTo` exists, while keeping `/app` Library and Stage 07 URL/history scoping unchanged.
2. Read-only `GET /api/dashboard` aggregation endpoint returning consistent, owner-scoped, non-conflated counts and bounded previews (`limit = 5`) in strictly 5 SQL data queries with zero migrations.
3. Cohesive dashboard sections: Overview summary tiles, Quick Save (URL-only), Overdue & Upcoming Reminders (direct Complete), Inbox Triage (Mark reviewed / Mark completed / Favourite / Reminder link / Archive modal), Recent Saves, Favourites preview, Processing Overview (honest AI disabled/unavailable messaging), Notification Overview (explicit Mark read only), Onboarding/Empty states, and Error + Retry state.
4. Scoped cache invalidation (`invalidateDashboard`) wired across all existing mutation surfaces.
5. Comprehensive unit, real PostgreSQL integration, benchmark, and Playwright E2E + WCAG 2.0/2.1/2.2 A+AA accessibility verification.

## 2. Out-of-Scope Boundaries

- No new database migrations or `stage_version` bump.
- No new runtime dependencies or paid services.
- No Stage 14 (Import/Export) or later features.
- No commits, pushes, merges, or deployments prior to independent review.

## 3. Work Packages Executed

| Package                                  | Files                                                                                                                                                                                                | Status    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Shared DTOs & Zod schemas                | `packages/shared/src/{dashboard.ts,dashboard.test.ts,index.ts}`                                                                                                                                      | Completed |
| Read-only DB aggregation repo            | `packages/database/src/{dashboard-repo.ts,index.ts}`                                                                                                                                                 | Completed |
| API route & OpenAPI path                 | `apps/api/src/{dashboard-routes.ts,resources-routes.ts,api.test.ts}`                                                                                                                                 | Completed |
| Web API client, keys & invalidation      | `apps/web/src/{api.ts,lib/dashboard-api.ts,lib/dashboard-invalidation.ts,lib/query-keys.ts,vite.config.ts}`                                                                                          | Completed |
| Routing, navigation & Dashboard UI       | `apps/web/src/{App.tsx,components/ui/Icons.tsx,components/layout/AppShell.tsx,pages/DashboardPage.tsx,pages/PublicPages.tsx}`                                                                        | Completed |
| Mutation invalidation wiring             | `SaveResourcePage`, `EditResourcePage`, `LibraryPage`, `ResourceDetailPage`, `DictionaryPages`, `RemindersPage`, `NotificationsPage`, `ResourceReminderCard`, `EnrichmentPanel`, `AiPreferencesCard` | Completed |
| Integration, unit, E2E & archive tooling | `apps/api/src/dashboard.integration.test.ts`, `apps/web/src/stage13.test.tsx`, `tests/e2e/stage13.spec.ts`, updated default-landing assertions, `scripts/review-archive.mjs`                         | Completed |
| Accessibility remediation found in E2E   | `apps/web/src/components/layout/AppShell.tsx` (WCAG 2.1 SC 2.5.3 `label-content-name-mismatch`)                                                                                                      | Completed |
| Documentation & review archive           | `docs/decisions/0023-dashboard-aggregation-and-routing.md`, `docs/stages/stage-13/01`–`11`, `F:\saved-resources-stage-13-review.zip`                                                                 | Completed |
