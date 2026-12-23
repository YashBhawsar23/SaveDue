# Stage 07-R — Independent Review Remediation Report

## 1. Summary

All five independent-review findings (`FIX-S7R-01` through `FIX-S7R-05`) have been reproduced, remediated, and verified against real PostgreSQL 18.6, Vitest, Playwright, and the expanded synthetic benchmark. Original Stage 07 review archive (`F:\saved-resources-stage-07-review.zip`, SHA-256 `59b9d52aebb4ddd9eb020fdda4a2fd227ff01df19dc82374c9adab9690aa1f5b`) was preserved untouched. No commit, push, merge, deployment, or Stage 08 work was performed.

## 2. Findings Reproduced, Root Causes, and Fixes

### `FIX-S7R-01` — Calendar Date & Timezone Correctness

- **Before reproduction (live Node v26.15.1 run):**
  - `America/Sao_Paulo`, `2018-11-04` → `2018-11-04T02:00:00.000Z` (`2018-11-03 23:00:00` local — wrong day!)
  - `America/Santiago`, `2024-09-08` → `2024-09-08T03:00:00.000Z` (`2024-09-07 23:00:00` local — wrong day!)
  - `Pacific/Apia`, `2011-12-30` → `2011-12-29T10:00:00.000Z` (`2011-12-29 00:00:00` local — wrong day!)
  - `nextCalendarDate("2100-12-31")` → `"2101-01-01"` → `localDateMidnightToUtc` threw `"Invalid calendar date."` (HTTP 500 on valid API max date!)
- **Root cause:** Two-pass fixed-point offset subtraction cannot handle skipped midnights or skipped full calendar days, and external input max year (`2100`) blocked the internally computed exclusive upper sentinel (`2101-01-01`).
- **Fix:**
  - Replaced two-pass subtraction in `packages/shared/src/search-validation.ts` with a cached `Intl.DateTimeFormat` coarse-bracket (`±26h`, 15-minute step) + binary-search resolver (`localDateMidnightToUtc` and `localDateExclusiveEndToUtc`).
  - Documented and verified semantics: ordinary midnight, earliest instant on ambiguous midnight (`America/Havana` `2024-11-03` → `04:00:00.000Z`), first valid instant on skipped midnight (`America/Sao_Paulo` `2018-11-04` → `03:00:00.000Z`; `America/Santiago` `2024-09-08` → `04:00:00.000Z`), empty interval `[d, d+1)` for skipped full calendar day (`Pacific/Apia` `2011-12-30` → `10:00:00.000Z` start & end), non-hour offsets/transitions (`Asia/Kolkata`, `Asia/Kathmandu`, `Australia/Lord_Howe`), and `2101-01-01` exclusive sentinel for `2100-12-31`.
  - Updated `apps/api/src/resources-routes.ts` to call `localDateExclusiveEndToUtc(query.savedTo, timezone)`.
- **Verification:** Expanded `packages/shared/src/search-validation.test.ts` and real-PG `apps/api/src/search.integration.test.ts` (Sao Paulo, Apia Dec 29/30/31, max date `2100-12-31` → HTTP 200).

### `FIX-S7R-02` — Search State Privacy Across Account Transitions

- **Root cause:** Stripping `?q=` from unauthenticated `/sign-in?returnTo=` redirects did not prevent browser Back/Forward entries from a prior session (or unassociated deep links) from restoring another user's search URL into the active authenticated UI and issuing requests with it.
- **Fix:**
  - Added opaque, non-reversible client-side history scope marker `deriveClientSearchScope(userId, sessionId)` (`__srScope`, never a token or credential) in `apps/web/src/lib/search-params.ts`.
  - Propagated `__srScope` cleanly in `apps/web/src/router-hooks.ts`, `apps/web/src/router.tsx`, and `apps/web/src/App.tsx` (`ProtectedWorkspace`), preserving dirty-navigation guards and avoiding duplicate history entries.
  - Guarded `apps/web/src/pages/LibraryPage.tsx` so any foreign/unassociated `/app?...` URL disables the outgoing query, shows a clean blank input, and `replaceState`s back to `/app` with the current scope. Keyed `SearchFilterBar` by `currentSearchScope`.
  - Explicitly documented the residual browser-history limitation and deep-link policy in `11-known-issues-and-handover.md`.
- **Verification:** Renamed stale-response test honestly in `apps/web/src/stage07.test.tsx` and added full Alice→Bob same-tab pending-response + Back-history isolation test plus cross-tab `BroadcastChannel` test. Added same-tab sign-out/sign-in `history.go(-4)` check in `tests/e2e/stage07.spec.ts`.

### `FIX-S7R-03` — Frontend Search State, Cache & Dictionary Cursor

- **Tag limit & dates (`SearchFilterBar.tsx`, `search-params.ts`):** Uses shared `SEARCH_TAG_FILTER_MAX` (20); disables unselected tags at limit with accessible status feedback while keeping selected tags removable; caps parsed URL tags instead of silently discarding all tags; validates `savedFrom`/`savedTo` bounds (`1970-01-01`..`2100-12-31`) inline while preserving user input.
- **Pending debounce (`SearchFilterBar.tsx`):** Cancels pending debounce via `useEffect` whenever committed `searchKey` changes externally (Back/Forward, clear, filter change, submit, unmount, or account switch).
- **IME composition (`SearchFilterBar.tsx`):** Suppresses `Enter`/submit while `composingRef.current` or `isComposing`/`keyCode === 229`, and schedules a single debounced search on `compositionEnd`.
- **Tag rename invalidation (`DictionaryPages.tsx`):** Invalidates `queryKeys.resourceList(userId)` immediately on successful tag rename while preserving `isCurrentSession(vars.capturedGen)`.
- **Dictionary cursor regression (`cursor.ts`, `organisation-repo.ts`, `organisation-routes.ts`, `index.ts`):** Added `decodeDictionaryCursor()` accepting only legacy v1 `{ c, i }` timestamp cursors; v2 resource cursors return HTTP `400 INVALID_CURSOR` on `/api/categories` and `/api/tags`.
- **Verification:** Added targeted unit/component tests in `search-cursor.test.ts`, `stage07.test.tsx` (19/20/21 tags, dates, debounce cancel, IME, tag rename cache invalidation), and integration test in `search.integration.test.ts`.

### `FIX-S7R-04` — Search Terms, SQL Optimization, Expanded Benchmark & E2E

- **Punctuation alongside searchable words (`resources-repo.ts`):** Skips standalone pure-punctuation tokens when sibling searchable terms exist (e.g., `"TitleOnlyToken ! DescOnlyToken"` and `"TitleOnlyToken - postgres"` match cleanly), while punctuation-only queries still short-circuit to `[]`.
- **Multi-term SQL optimization (`resources-repo.ts`):** Expanded benchmark initially measured `quota_1000_20_term_search` at `1,064.55 ms` p50 (`1,436.96 ms` p99) because PostgreSQL inlined `CROSS JOIN LATERAL` per term. Combining pure lexical terms into a single `plainto_tsquery('simple', $combined)` and removing unnecessary `ORDER BY t.id` in `string_agg` dropped p50 to **`266.32 ms` (4.0× faster)** and HTTP API 20-term p50 to **`277.03 ms` (3.76× faster)** with zero schema change.
- **Expanded benchmark (`scripts/benchmark-search.mjs`):** Now covers 1,000 rich rows (900-char descriptions, 1,200-char notes, up to 4 tags/row), all 5 sorts, page-2 cursor pagination, cross-field multi-term, URL-like multi-term, 20-term max query, separate HTTP API measurements, and 4× concurrent API requests. Fixed `verified-test-db.ts` import extension.
- **Expanded E2E (`tests/e2e/stage07.spec.ts`):** Added resource edit search-membership update, same-session Back/Forward, tag rename cache invalidation on `goBack()`, 26-item pagination + `Load more` + sort reset, and same-tab sign-out/sign-in Back-history isolation.

### `FIX-S7R-05` — Exact Original Traceability & Doc Accuracy

- Restored exact verbatim original `S7-01`–`S7-65` definitions in `docs/stages/stage-07/10-requirements-traceability.md`, fixed the malformed `S7-24` Markdown row, corrected `ix_resources_user_title_sort` fallback documentation from `original_url` to `normalised_url`, updated `04-api-contract-and-validation.md` (`limit` 1–100 default 25, error code `VALIDATION_ERROR`, `{ items, nextCursor }`), and expanded restricted private-beta prerequisites in `11-known-issues-and-handover.md`.

## 3. Remaining Limitations

- **`KI-S7-04` / `S7-65`:** Remote GitHub Actions CI remains `NOT VERIFIED` until project owner authorises commit and push.
- **`KI-S7-05`:** JavaScript cannot retroactively erase historical browser history entries; external reverse proxies/CDNs may log `?q=` URLs unless redacted at the hosting layer.
- Standalone production API memory remains to be measured under actual hosting (combined benchmark+API RSS was `122.9 MB`).
- Deferred features: `FR-SEARCH-004` semantic search (Stage 16), upcoming-reminder sort (Stage 11).

## 4. Final Local Readiness Recommendation

Stage 07-R resolves all five independent review findings with clean regression evidence, zero new runtime dependencies, zero database schema modifications beyond existing `0006_resource_search.sql`, and preserved Stage 01–06 isolation guarantees. **Recommended for independent Stage 07-R approval** prior to commit/push on `feature-testing` and remote CI verification.
