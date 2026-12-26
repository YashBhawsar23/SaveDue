# Stage 16 — Frontend and Accessibility

## 1. Integration Surface

- Added [`RelatedResourcesPanel.tsx`](file:///F:/saved-resources/apps/web/src/components/resources/RelatedResourcesPanel.tsx) to [`ResourceDetailPage.tsx`](file:///F:/saved-resources/apps/web/src/pages/ResourceDetailPage.tsx).
- Centralized owner-scoped invalidation helper [`related-invalidation.ts`](file:///F:/saved-resources/apps/web/src/lib/related-invalidation.ts) wired across all 7 mutation surfaces (`ResourceDetailPage`, `SaveResourcePage`, `EditResourcePage`, `LibraryPage`, `DictionaryPages`, `DashboardPage`, `EnrichmentPanel`).
- Existing Stage 13.1 homepage (`/`), authentication pages, dashboard, and library search bar remain unchanged.
- No controls were added for unimplemented semantic search or deferred smart-collection CRUD.

## 2. Runtime Safety, Session Binding & Bundle Purity

- Pure Zod-free runtime guard `isRelatedResourcesResponse(value, expectedSourceId?)` in [`response-guards.ts`](file:///F:/saved-resources/apps/web/src/lib/response-guards.ts) validates envelope, source ID match, method, UUIDs, unique allowed reasons, finite positive score, `<= 10` items, non-self reference, and Unicode code-point title length (`<= 300`).
- Forwards `AbortSignal` and `captureExpectedAuthContext()` headers (`x-sr-expected-user-id`, `x-sr-expected-session-id`), discards delayed cross-session responses via `isCurrentSession(...)`, skips retries on `400/401/403/404/409/INVALID_RESPONSE`, triggers `handleAuthExpiry` on `401`, and refreshes once when `extractionStatus` transitions from `queued`/`processing` to `extracted`/`limited`.
- Production bundle leak scan on `apps/web/dist/assets/index-*.js` confirmed zero `zod`, `pg`, `node-pg-migrate`, or `@saved-resources/database` leaks.

## 3. Accessibility, Responsiveness & Evidence

- Semantic `<section aria-labelledby="related-resources-heading">` with `<h2>` heading.
- Honest disclosure text: `"Matched locally by category, tags, site, and keywords (no external AI)"`.
- Loading state announces `role="status" aria-busy="true" aria-label="Loading related links"`.
- Error state renders `Alert tone="error"`; empty state displays clear actionable copy.
- Links use `min-w-0 break-words [overflow-wrap:anywhere]` and `truncate` hostname labels; badges wrap cleanly with zero overflow down to **`320px`** width.
- Match reason badges use plain text (`"2 shared tags"`, `"Same category"`, `"Same site"`, `"Shared keywords"`).
- Covered by [`apps/web/src/stage16.test.tsx`](file:///F:/saved-resources/apps/web/src/stage16.test.tsx) (`8/8`) and real Playwright + axe suite [`tests/e2e/stage16.spec.ts`](file:///F:/saved-resources/tests/e2e/stage16.spec.ts) (`1/1`, desktop + `320px` mobile, zero axe violations, screenshots inspected visually):
  - [`01-desktop-related-resources.png`](file:///F:/saved-resources/docs/stages/stage-16/screenshots/01-desktop-related-resources.png)
  - [`02-mobile-320-related-resources.png`](file:///F:/saved-resources/docs/stages/stage-16/screenshots/02-mobile-320-related-resources.png)
