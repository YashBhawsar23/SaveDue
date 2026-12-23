# Stage 07 — Architecture and Search Design

## 1. End-to-End Architecture

Stage 07 keeps all search, filtering, sorting, and pagination logic inside the existing monorepo boundaries:

1. **`packages/shared/src/search-validation.ts` (`@saved-resources/shared/search-validation`):**
   - Zod-free pure validation and normalization utilities shared by frontend, API, and database layers.
   - Enforces query limits (`200` code points, `800` UTF-8 bytes, `20` terms), multi-tag limit (`20` UUIDs), `UNCATEGORISED_FILTER_VALUE = "uncategorised"`, and allowlisted sorts (`newest`, `oldest`, `updated`, `title-asc`, `title-desc`).
   - Provides `normalizeSearchQuery`, `escapeLikeLiteral`, `isUrlLikeSearchTerm`, `isValidCalendarDate`, `nextCalendarDate`, and DST-safe `localDateMidnightToUtc` via `Intl.DateTimeFormat`.

2. **`packages/shared/src/resources.ts`:**
   - Strictly extends `listResourcesQuerySchema` with `q`, `categoryId`, `tagIds`, `status`, strict `"true"|"false"` `isFavourite`, `processingStatus: "manual"`, `savedFrom`, `savedTo`, `sort` (default `"newest"`), `limit`, and `cursor`.
   - Rejects unknown query parameters, reversed date ranges, invalid UUIDs, and invalid enums.

3. **`packages/database/src/cursor.ts`:**
   - Versioned v2 opaque cursor carrying a 16-hex SHA-256 `computeSearchContextFingerprint` binding `user_id`, canonical query, filter criteria, date bounds, timezone, and sort order.
   - Contains zero raw search text, resource titles, or URLs.
   - Title sorts encode only the anchor resource UUID (resolved owner-scoped in SQL).
   - Legacy v1 `{ c, i }` cursors remain accepted solely for default unfiltered `newest`-first requests.

4. **`packages/database/src/resources-repo.ts`:**
   - `listResources()` executes under `withUserTransaction` with `SET LOCAL statement_timeout = 3000`.
   - Builds parameterized SQL combining cross-field PostgreSQL `'simple'` `tsvector` matching (`user_title`, `user_description`, `original_url`, `normalised_url`, tag names, and `personal_notes`) with an escaped `ILIKE ... ESCAPE '\'` URL substring fallback for URL-like terms.
   - Returns empty results immediately for punctuation-only queries.
   - Supports multi-tag AND filtering via `EXISTS`, `categoryId` / `uncategorised`, scalar status/favourite filters, and UTC date bounds.
   - Uses a fixed allowlist `ORDER BY` with UUID tie-breaker for deterministic pagination.

5. **`apps/api/src/resources-routes.ts`:**
   - Loads user timezone via `getOrCreateUserPreferences` only when `savedFrom` or `savedTo` is supplied.
   - Returns `400 INVALID_CURSOR` for mismatched, cross-account, malformed, or deleted title-sort anchors.
   - Never logs or echoes raw `?q=` query text.

6. **`apps/web/`:**
   - `apps/web/src/lib/search-params.ts`: Bidirectional URL query parsing/serialisation (never persists cursors).
   - `apps/web/src/components/resources/SearchFilterBar.tsx`: Debounced search (300 ms `replaceState`), immediate submit (push history), IME composition guard, view shortcuts (`All`, `Active`, `Favourites`, `Archived`), sort dropdown, collapsible desktop filter panel, accessible mobile `Modal`, active filter pills, and `Clear all filters`.
   - `apps/web/src/pages/LibraryPage.tsx`: URL-driven server-side state, immediate selection/bulk-snapshot reset on context change, distinct empty vs no-match vs `INVALID_CURSOR` vs `Load more` error states, `aria-live="polite"` status announcements, and honest `"X shown"` count label.
