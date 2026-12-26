# Stage 13 — Frontend and Integrated User Experience

## 1. Routing & Navigation

- **New route:** `/app/dashboard` (`DashboardPage`) registered in `apps/web/src/App.tsx`.
- **Default post-sign-in landing:** `SignInPage` (`apps/web/src/pages/PublicPages.tsx`) redirects to `/app/dashboard` when no explicit safe `returnTo` query parameter is provided. Explicit safe `returnTo` destinations continue to be honoured directly.
- **Authenticated Not Found CTA:** Points to `/app/dashboard`.
- **Sidebar navigation:** Added `Dashboard` link (`IconLayoutGrid`) at the top of the Workspace group in `apps/web/src/components/layout/AppShell.tsx` with `aria-current="page"`.
- **Library preservation:** `/app` retains full Stage 07 search, filters, sorting, URL query state, `__srScope` history scoping, and dirty-navigation guards.

## 2. Dashboard Sections & Workflows (`apps/web/src/pages/DashboardPage.tsx`)

1. **Quick Save (`QuickSaveCard`):** URL-only instant save reusing `validateAndNormalizeResourceUrl` and `resourcesApi.create`. Detects query parameters and displays an explicit privacy hint before saving. Handles duplicate `409` responses with an `"Open existing saved link"` link. Prevents double-submission via ref + pending button state.
2. **Welcome Onboarding:** Shown strictly when `activeResources === 0 && archivedResources === 0` after a successful load.
3. **Summary Stat Tiles (7 tiles):** Active links, Unreviewed, Overdue, Upcoming, Processing, Favourites (links to `/app?isFavourite=true`), Unread (links to `/app/notifications`).
4. **Overdue & Upcoming Reminders:** Overdue prioritised ahead of Upcoming with timezone-aware timestamps (and original scheduling timezone when different from account timezone) plus direct `Complete` button with optimistic-concurrency `409` refresh.
5. **Inbox Triage:** Active unreviewed links with inline `Mark reviewed`, `Mark completed`, `Favourite`/`Unfavourite` (`aria-pressed`), `Reminder` detail link, and `Archive` confirmation `Modal`.
6. **Recent Saves & Favourites:** Up to 5 recent saves with lifecycle/extraction/AI badges, and up to 5 favourites with inline unfavourite button and `"View all (N)"` link to `/app?isFavourite=true`.
7. **Processing Overview:** Displays real Stage 09 & Stage 10 counts (`Extraction waiting`, `Extracted`, `Extraction issues`, `AI waiting`, `AI ready`, `Manual links`) plus honest notice when server AI is unavailable or user AI consent is off.
8. **Notifications Overview:** Unread-first preview (up to 5). Never auto-marks read on load or reload; provides explicit per-row `Mark read` button wired to `notificationsApi.markRead`.
9. **Loading & Error States:** Structured skeleton during load; explicit error alert with `Retry` on failure (never displays fake zero counts or onboarding).

## 3. Scoped Cache Invalidation (`invalidateDashboard`)

Added `queryKeys.dashboard(userId)` (`[userId, "dashboard"]`) and `invalidateDashboard(queryClient, userId)` (`apps/web/src/lib/dashboard-invalidation.ts`), wired cleanly into:

- `SaveResourcePage.tsx`, `EditResourcePage.tsx`, `LibraryPage.tsx`, `ResourceDetailPage.tsx`
- `DictionaryPages.tsx`
- `RemindersPage.tsx`, `ResourceReminderCard.tsx`
- `NotificationsPage.tsx`
- `EnrichmentPanel.tsx` (all 3 mutations: deadline reminder, suggestion review, request enrichment)
- `AiPreferencesCard.tsx`
- `DashboardPage.tsx` itself (Quick Save, resource triage patches, reminder completion, mark notification read)

No duplicate polling timer was introduced; `AppShell` retains the sole `queryKeys.notificationUnreadCount(userId)` query key.
