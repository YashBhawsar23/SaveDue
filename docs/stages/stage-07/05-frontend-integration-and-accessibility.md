# Stage 07 — Frontend Integration and Accessibility

## 1. Key Components & Changes

- **`apps/web/src/components/resources/SearchFilterBar.tsx`:**
  - Labelled search input (`Search saved links`), 300 ms debounce (`replaceState`), immediate submit (push history), and IME composition guard (`isComposing`).
  - Server-side view shortcuts: `All`, `Active`, `Favourites`, `Archived`.
  - Sort selector (`Newest saved`, `Oldest saved`, `Recently updated`, `Title A–Z`, `Title Z–A`).
  - Collapsible desktop filter panel and mobile `Modal` (`Filter links`) containing Category (including `Uncategorised`), multi-tag AND checkboxes, and timezone-labelled `Saved from` / `Saved to` date inputs.
  - Active filter chips with individual remove buttons and `Clear all filters`.
  - **WCAG 2.2 AA target-size fix:** `Clear search` button bumped to `h-7 w-7` (`28×28px`) and active filter chip remove buttons bumped to `h-6 w-6` (`24×24px`) after Playwright axe-core caught an initial `22×22px` `target-size` violation on `Clear search`.

- **`apps/web/src/pages/LibraryPage.tsx`:**
  - Drives all queries from URL search parameters via `apps/web/src/lib/search-params.ts` (cursors never persisted in URLs).
  - Clears selection and bulk-action snapshots immediately whenever the search/filter/sort context changes.
  - Renders distinct UI states: empty library, no-match search/filter, `INVALID_CURSOR` recovery, and `Load more` error state.
  - Uses `aria-live="polite"` status region and honest `"X shown"` label (never fabricates unqueried total counts).

- **`apps/web/src/lib/data-hooks.ts` & `query-keys.ts`:**
  - Added `resourceSearchList` query key nested under the `resourceList` prefix so existing mutations invalidate search results automatically.
  - `useResourcesInfinite` sets `gcTime: 2 * 60_000` to limit in-memory cache retention.

- **`apps/web/index.html`, `App.tsx`, `query-utils.ts`:**
  - Added `<meta name="referrer" content="no-referrer" />`.
  - Stripped `location.search` from `/sign-in?returnTo=...` redirects so search terms are never leaked across auth redirects.

## 2. Responsive & Accessibility Verification

- Viewports verified: `1440×900`, `1024×768`, `768×1024`, `390×844`, and `320×568` with zero horizontal overflow.
- Automated axe-core checks run on `search-results-desktop`, `combined-filters-desktop`, `no-match-state`, and `mobile-filter-dialog`.
