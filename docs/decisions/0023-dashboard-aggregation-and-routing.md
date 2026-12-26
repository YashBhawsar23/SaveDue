# ADR-0023 — Dashboard Aggregation, Snapshot Consistency, and Post-Sign-In Routing

- **Status:** Proposed (Stage 13 implementation, pending independent review)
- **Date:** 2026-12-26
- **Stage:** Stage 13 — Dashboard and Integrated User Experience
- **Related Requirements:** `FR-DASH-001`, `FR-DASH-002`, `NFR-COST-001`, `NFR-SEC-001`, `NFR-PRIV-001`, `NFR-PERF-001`, `NFR-A11Y-001`

## Context

Stages 01–12 implemented authentication and user isolation (Stage 03), core resources (Stage 04), organisation (Stage 05), design system and library UI (Stage 06), full-text search and URL-synced pagination (Stage 07), durable PostgreSQL background jobs (Stage 08), webpage extraction (Stage 09), optional AI enrichment (Stage 10), one-time UTC/timezone-aware reminders and resource lifecycle (Stage 11), and in-app/opt-in email notifications (Stage 12).

Stage 13 unites these capabilities into a single actionable workspace landing page without introducing a new database migration, breaking Stage 07 Library URL state/history scoping, double-counting processing rows, creating duplicate polling loops, or exceeding zero-cost infrastructure limits (`NFR-COST-001`, ₹0 / \$0/month).

## Decision

1. **Dedicated `/app/dashboard` route and default post-sign-in destination:**
   - Add `/app/dashboard` as a dedicated authenticated route rendered inside `AppShell`.
   - Update `SignInPage` default landing (when no explicit safe `returnTo` query parameter is provided) from `/app` to `/app/dashboard`.
   - Preserve `/app` as the dedicated Library route with full Stage 07 search/filter/sort URL state, `__srScope` browser history scoping, dirty-navigation protection, and cross-account isolation. Explicit safe `returnTo` values continue to redirect directly to the requested route.

2. **Single read-only `REPEATABLE READ` aggregation endpoint (`GET /api/dashboard`):**
   - Execute `getDashboardSnapshot(pool, userId, { serverAiAvailable })` inside one `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction with transaction-local `set_config('app.current_user_id', $1, true)`.
   - Issue **strictly 5 bounded SQL data queries** (zero row locks, zero writes, zero external fetches, zero job enqueues):
     1. Server clock (`clock_timestamp()`), user preferences (`timezone`, `ai_enrichment_enabled`), resource lifecycle/favourite counts, overdue/upcoming reminder counts, unread notification count, and non-conflated processing counts (counting resources with active extraction **or** active enrichment once via a single `COUNT(*) FILTER`).
     2. Recent active saves, favourites preview, and active unreviewed Inbox triage preview combined via `UNION ALL`, each capped at `DASHBOARD_PREVIEW_LIMIT = 5`.
     3. Active/attention processing preview capped at `5`.
     4. Overdue and upcoming scheduled reminders combined via `UNION ALL`, each capped at `5`, reusing the exact Stage 11 boundary (`due_at <= server_time` overdue, `due_at > server_time` upcoming).
     5. Notifications preview (unread-first, newest-first) capped at `5`.
   - Return `Cache-Control: no-store` and `Pragma: no-cache`, require verified authentication (`requireVerifiedAuth`), enforce existing `res:read` rate limiting, and register inside `apps/api/src/resources-routes.ts` (avoiding unnecessary edits to `apps/api/src/app.ts`).

3. **Zero new database migrations & strict response allow-listing:**
   - Existing tables and indexes across migrations `0001`–`0014` satisfy all dashboard queries; `stage_version` remains `stage-12`.
   - Response DTOs exclude private notes, extracted page bodies, AI summaries/suggestions, credentials, job tokens, and raw error stacks.

4. **Shared unread state, explicit Mark read, and zero duplicate polling:**
   - Dashboard reads never auto-mark notifications as read. Users explicitly click `Mark read` per row, calling the existing `notificationsApi.markRead` endpoint.
   - `AppShell` continues to own the single unread badge query key (`queryKeys.notificationUnreadCount(userId)`), invalidated alongside `queryKeys.dashboard(userId)` via `invalidateDashboard(queryClient, userId)` whenever mutations complete.

5. **Honest error, empty, and AI-unavailable states:**
   - Failed `GET /api/dashboard` requests render an explicit error alert with `Retry` — never fabricated zero counts or onboarding empty states.
   - When `serverAiAvailable` is `false` or `userAiEnabled` is `false`, the Processing overview communicates that explicitly while manual saving and organisation remain fully available.

## Consequences

- Constant 5-query snapshot consistency across every count and preview, with measured payload ~`16.3 KiB` and `p50` `25.66 ms` (`p95` `45.51 ms`) at 1,000 resources on isolated PostgreSQL 18.6.
- Zero new runtime dependencies and zero database migrations.
- Existing web tests and E2E specs asserting default post-sign-in landing were updated to verify `/app/dashboard` before navigating to `/app` when testing Library workflows.
- Minor trade-off: main web JS chunk grew from `508.18 kB` (`140.47 kB` gzip) to `537.17 kB` (`145.44 kB` gzip), `+28.99 kB` raw (`+4.97 kB` gzip); Vite's informational `> 500 kB` chunk warning remains deferred to Stage 18 route-level code splitting.
