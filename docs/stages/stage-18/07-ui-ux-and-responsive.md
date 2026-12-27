# Stage 18 — UI/UX and Responsive Design Corrections

## Changes Verified

- **Auth-page visual alignment (pre-existing uncommitted UI fix preserved & verified in Stage 18/18-R):** Public authentication routes (`/register`, `/sign-in`, `/forgot-password`, `/verify-email-pending`, `/verify-email`, `/reset-password`, `/account-deleted`) use SaveDue's official Playful Functionalism palette (`#fdf5e9`, `#ffd641`, `#2441d5`, `#211915`, `HomeBrandMark`, pill nav links with `transition-none`, split card on `md+`, compact header on mobile). Stage 18-R updated the split-card bullet wording from `"Zero clutter, zero tracking"` to **`"No ads or third-party trackers"`**.
- **Toast feedback & timer accuracy ([Toast.tsx](file:///F:/saved-resources/apps/web/src/components/ui/Toast.tsx)):** StrictMode-safe monotonic toast IDs, timer creation/cancellation moved out of state updaters into `useEffect([items])`, per-toast independent 5s auto-dismiss timers, `MAX_VISIBLE_TOASTS = 3` eviction cleanup, and `text-success-border` success checkmark.
- **Lazy loading & recovery states ([RouteBoundary.tsx](file:///F:/saved-resources/apps/web/src/components/RouteBoundary.tsx)):** Accessible `role="status"` loading fallback with `aria-busy="true"` on the outer wrapper, route-matched reserved height (`min-h-[580px]` register, `min-h-[520px]` sign-in, `min-h-[360px]` other public auth routes), `.catch(() => {})` on speculative preloads, and safe single-reload stale-chunk recovery UI (`recoveryAlertShown: true`, `unhandledPageErrors: 0`).

## Responsive Matrix (`320px` – `1440px`)

Automated Playwright verification via [audit-stage18-ui.mjs](file:///F:/saved-resources/scripts/audit-stage18-ui.mjs) against the real API and isolated PostgreSQL test database across **19 routes × 7 viewports (`320`, `360`, `390`, `768`, `1024`, `1280`, `1440`) = 133 checks** ([stage18-r-ui-audit.json](file:///F:/saved-resources/docs/stages/stage-18/benchmarks/stage18-r-ui-audit.json)):

- **Populated-state verification:** **`19 / 19`** (`allPopulatedVerified: true`, zero unexpected error banners).
- **Horizontal document & internal component overflow:** **`0 / 133`** (`overflows: {}` on every route and viewport).
- Tested routes: `/`, `/register`, `/sign-in`, `/forgot-password`, `/verify-email-pending`, `/app/dashboard`, `/app`, `/app/resources/new`, `/app/resources/:id`, `/app/reminders`, `/app/notifications`, `/app/categories`, `/app/tags`, `/settings`, `/settings/profile`, `/settings/password`, `/settings/sessions`, `/settings/delete-account`, `/app/owner`.

## Evidence Screenshots (`docs/stages/stage-18/screenshots/`)

- `01-home-desktop.png`, `01-home-mobile.png` — Official interactive homepage.
- `02-register-desktop.png`, `02-register-mobile.png` — Cohesive theme split-card registration (showing `"No ads or third-party trackers"`).
- `03-signin-desktop.png`, `03-signin-mobile.png` — Cohesive theme split-card sign-in.
- `04-dashboard-desktop.png`, `04-dashboard-mobile.png` — **Live populated** Dashboard from isolated real API + PG 18.6 (2 active, 2 unreviewed, 1 upcoming reminder with Japanese Unicode title, 2 processing, 1 favourite, 1 unread, Inbox triage).
- `05-library-desktop.png`, `05-library-mobile.png` — Real populated Library.
- `06-detail-desktop.png`, `06-detail-mobile.png` — **Live populated** Resource Detail (`desktop` & `390px` mobile with Japanese Unicode title, wrapped long URL, tags, private note, extraction queued).
- `07-owner-desktop.png`, `07-owner-mobile.png`, `07-owner-mobile-320.png`, `07-owner-directory-mobile-320.png` — **Live populated** Owner overview & scrolled registered-accounts directory (`desktop`, `390px`, and `320px` confirming long Unicode email wrapping cleanly inside the card with zero overflow).
