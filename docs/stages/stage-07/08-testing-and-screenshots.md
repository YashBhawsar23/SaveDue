# Stage 07 — Testing Strategy and Screenshot Inventory

## 1. Automated Test Coverage

- **Shared validation unit tests (`packages/shared/src/search-validation.test.ts`):** 6 tests covering query bounds, whitespace/code-point/byte truncation, LIKE escaping, URL-like detection, calendar-date validation, and DST-safe timezone conversion.
- **Database cursor unit tests (`packages/database/src/search-cursor.test.ts`):** 4 tests covering v2 context-bound encoding/decoding, fingerprint mismatch rejection, zero raw-query leakage inside cursors, title-sort anchor-only cursors, and legacy v1 compatibility rules.
- **API & database integration tests (`apps/api/src/search.integration.test.ts`):** 3 comprehensive tests covering cross-field FTS, URL substring fallback, punctuation-only empty results, multi-tag AND, category/`uncategorised`, date bounds, deterministic pagination across all 5 sorts, deleted title-sort anchor `400 INVALID_CURSOR`, cross-account isolation, `?q=` log-leak prevention, and disposable migration `0006` down/re-up rollback.
- **Frontend unit/component tests (`apps/web/src/stage07.test.tsx`):** 5 tests covering debounced URL sync, IME guard, view shortcuts, filter panel, active pills, `Clear all filters`, and `503`/error recovery states.
- **Archive exclusion guard (`scripts/review-archive.test.ts`):** 5 synthetic tests preserving all fail-closed secret-exclusion guarantees.
- **Playwright E2E (`tests/e2e/stage07.spec.ts`):** 1 full end-to-end journey covering desktop search, URL search, category/tag filter, date filter, reload URL restore, selection clearing, no-match state, sort changes, tag rename reflection, responsive `320`–`1440` overflow checks, mobile filter modal, account-switch isolation, and 4 axe-core accessibility scans.

## 2. Screenshot Inventory (`docs/stages/stage-07/screenshots/`)

| File                              | Description                                              |
| --------------------------------- | -------------------------------------------------------- |
| `01-desktop-search-results.png`   | Desktop search results view (`1440×900`)                 |
| `02-combined-filters-desktop.png` | Desktop combined category/tag/status filters             |
| `03-no-match-state.png`           | Distinct no-match search/filter empty state              |
| `04-category-tag-filter.png`      | Category and multi-tag AND filtering view                |
| `05-date-filter-desktop.png`      | Timezone-labelled date range filter panel                |
| `06-mobile-filter-dialog.png`     | Mobile `Filter links` modal (`390×844`, axe clean)       |
| `07-mobile-search-results.png`    | Mobile search results layout (`390×844`)                 |
| `08-keyboard-focus.png`           | Keyboard focus indicator state on search/filter controls |
