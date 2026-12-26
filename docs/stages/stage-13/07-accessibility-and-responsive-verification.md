# Stage 13 — Accessibility and Responsive Verification

## 1. Automated WCAG 2.0 / 2.1 / 2.2 A+AA Scans

`tests/e2e/stage13.spec.ts` executes `@axe-core/playwright` with tags `["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]` (failing on any `serious` or `critical` violation) across three Dashboard states:

- `dashboard-empty-desktop` (1280×800, brand-new account onboarding): **PASS** (`0` serious/critical violations)
- `dashboard-populated-desktop` (1280×800, with overdue reminder, unread notification, favourite, and recent save): **PASS** (`0` serious/critical violations)
- `dashboard-mobile` (390×844): **PASS** (`0` serious/critical violations)

`tests/e2e/stage12.spec.ts` was also re-run after the `AppShell.tsx` fix and passed cleanly.

## 2. Genuine Accessibility Issue Found & Remediated

During the `dashboard-populated-desktop` axe scan (which included `wcag21a`), Playwright caught a real **WCAG 2.1 SC 2.5.3 (`label-content-name-mismatch`)** violation originating from Stage 12's sidebar link in `apps/web/src/components/layout/AppShell.tsx`:

- **Before:** `<a href="/app/notifications" aria-label="Notifications (1 unread)">` with visible text `Notifications 1` (badge marked `aria-hidden="true"`).
- **Fix:** Removed the mismatched `aria-label` and `aria-hidden`, rendering the visible badge count followed by `<span className="sr-only"> unread</span>`, so visible text (`Notifications 1`) is a prefix of the accessible name (`Notifications 1 unread`).
- **Regression update:** Updated `tests/e2e/stage12.spec.ts:273` from `"Notifications (1 unread)"` to `"Notifications 1 unread"`.

## 3. Responsive Layout Checks

- Verified horizontal overflow check (`document.documentElement.scrollWidth <= window.innerWidth + 1`) at `390×844` on the populated Dashboard in `tests/e2e/stage13.spec.ts`: **PASS** (`false`).
- Stat tiles use `grid-cols-2 sm:grid-cols-4 lg:grid-cols-7`; card grids collapse cleanly to single-column on small screens and two-column on `lg:`.

## 4. Semantic Structure & Keyboard Controls

- Semantic `<header>`, `<section aria-labelledby=...>`, `<dl>`/`<dt>`/`<dd>` processing metrics, `<ul>`/`<li>` lists, `role="status" aria-live="polite"` loading skeleton, and native `<Link>` / `<Button>` controls.
- `Favourite`/`Unfavourite` toggle exposes `aria-pressed={item.isFavourite}`.
- Icon-only unfavourite button in Favourites carries an explicit accessible label (`Remove <title> from favourites`).
- Archive action opens the shared accessible `Modal` confirmation dialog before mutating state.
- Current route in `AppShell` navigation sets `aria-current="page"`.
