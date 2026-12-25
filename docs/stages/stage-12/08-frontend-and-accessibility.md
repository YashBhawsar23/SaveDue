# Stage 12 — Frontend and Accessibility

- **Navigation entry (`AppShell.tsx`):** Added `Notifications` link with bell icon, live unread badge (`99+` cap), descriptive `aria-label` (`Notifications (N unread)`), and polite `sr-only` live region. Uses bounded 60-second visibility-aware polling (no WebSockets), cleared immediately when `UserQueryProvider` rotates on sign-out/account switch.
- **Notification centre (`NotificationsPage.tsx`, `/app/notifications`):**
  - `Unread (N)` and `All` tabs (`role="tablist"`).
  - Visual read/unread distinction + `Unread` / `Archived link` badges.
  - Plain-text rendering of notification titles (verified inert against `<script>` payloads).
  - Per-item `Mark read` and `Mark all read` (sends server `cutoffAt` so concurrently arriving notifications remain unread).
  - Load-more keyset pagination, loading skeleton (`ResourceListSkeleton`), empty, error, and retry states.
  - Session-generation guards on all mutations.
- **Preferences (`NotificationPreferencesCard.tsx`, `/settings`):** Opt-in email checkbox (off by default), in-app toggle (on by default), honest server-disabled and unverified-email notices.
- **Public unsubscribe page (`UnsubscribePage.tsx`, `/unsubscribe?token=...`):** Read-only check on GET; explicit user confirmation button posts to `/api/notifications/unsubscribe`.
- **Accessibility & responsiveness:** Verified with Playwright + `@axe-core/playwright` WCAG 2.2 AA rules across desktop and `390×844` mobile viewports with zero serious/critical violations.
