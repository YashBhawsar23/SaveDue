# Stage 17.1 — Frontend and Accessibility

## 1. Route and Navigation

- Route: `/app/owner` wrapped in `ProtectedWorkspace` and `AppShell`.
- Page title: `Owner overview · SaveDue`.
- Navigation entry: `Administration → Owner` in `AppShell` sidebar/drawer, shown **exclusively** when `account?.isOwner === true`.

## 2. Layout and Responsiveness

- Uses existing SaveDue design tokens (`surface`, `surface-subtle`, `border`, `ink`, `ink-secondary`, `ink-muted`, `Badge`, `Alert`, `Button`, `EmptyState`, `Skeleton`).
- Compact 5-card overview grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-5`).
- Directory switches cleanly between:
  - Desktop/tablet (`sm:`+): semantic `<table>` with `scope="col"` headers and `table-fixed` layout.
  - Mobile (`320px+`): stacked card `<ul>` with `[overflow-wrap:anywhere]` so long and Unicode email addresses wrap cleanly with zero horizontal overflow.
- In-memory Previous / Next cursor stack (never stored in URLs, `localStorage`, or `sessionStorage`).

## 3. UI States

- **Loading:** Accessible `role="status"` skeletons for summary cards and directory rows.
- **Empty:** Clean `EmptyState` when zero accounts exist.
- **Error:** Clear error `Alert` with explicit Retry action.
- **Revoked / Disabled (`403` / `404`):** Cancels and purges `queryKeys.owner(userId)` from React Query immediately and renders a clean access-unavailable state linking back to Dashboard.
- **Temporarily Unavailable (`503`):** Warning `Alert` noting read-only database unavailability with Retry button.
- **Rate Limited (`429`):** Warning `Alert` displaying `Retry-After` guidance when provided.
- **Session Expiry / Context Mismatch (`401` / `409`):** Handled via `useAuthExpiryRedirect` with `isCurrentSession(capturedGen)` guard so delayed responses from a prior session never affect the active session.

## 4. Accessibility

Verified via `@axe-core/playwright` on both desktop (`1280×800`) and mobile (`320×740`) viewports with zero violations, semantic landmarks, table headers, status live regions, and keyboard-focusable controls.
