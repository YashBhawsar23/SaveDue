# ADR-0018: Native PostgreSQL Full-Text Search, Filters, Sorting, and Context-Bound Keyset Pagination

- **Status:** Accepted (Stage 07 implementation, pending independent review)
- **Date:** 2026-12-23
- **Deciders:** Principal Engineer / Project Owner
- **Supersedes / Extends:** Extends ADR-0013 (PostgreSQL driver & migrations), ADR-0014 (OpenAPI & Zod validation), ADR-0015 (Core resource model), ADR-0016 (Organisation model)

## Context

Stage 07 introduces cross-field search (`FR-SEARCH-001`), server-side filtering (`FR-SEARCH-002`), deterministic sorting, and keyset pagination (`FR-SEARCH-003`) for SaveDue under strict project constraints:

- **Zero-cost mandate (`NFR-COST-001`):** ₹0 / \$0 per month recurring infrastructure expenditure.
- **Memory budget:** ~512 MB backend runtime target.
- **Isolation & privacy:** Every search result, count, and pagination anchor must stay strictly scoped to the authenticated user via PostgreSQL RLS and explicit `user_id` predicates.
- **No external services:** Elasticsearch, Algolia, Meilisearch, Redis, and `pgvector` are excluded.

## Decision

1. **Native PostgreSQL full-text search with `'simple'` dictionary.**
   - Combine `user_title`, `user_description`, `original_url`, `normalised_url`, associated tag names, and `personal_notes` using `to_tsvector('simple', ...)` and `plainto_tsquery('simple', ...)` evaluated **once per row** via `CROSS JOIN LATERAL` (avoiding repeated document construction on multi-term queries up to 20 terms).
   - Standalone pure-punctuation tokens alongside searchable words are skipped for lexical matching so queries such as `"OWASP ! security"` still match valid sibling terms; punctuation-only queries return an empty result set immediately without running a table scan.
   - Rationale: Language-neutral `'simple'` tokenization works predictably for technical identifiers, URLs, product names, and mixed-language saves without stemming surprises or extension overhead.

2. **Bounded escaped `ILIKE` URL-substring fallback.**
   - When a normalised query term resembles a URL fragment or host, append an escaped `ILIKE ... ESCAPE '\'` predicate on `original_url` and `normalised_url` so partial domain/path queries match reliably without wildcard injection.
   - Punctuation-only queries return an empty result set immediately without running a table scan.

3. **Targeted additive B-tree indexes only (`0006_resource_search.sql`).**
   - Add three composite B-tree indexes on `app.resources`:
     - `ix_resources_user_updated_id` (`user_id`, `updated_at DESC`, `id DESC`)
     - `ix_resources_user_status_fav_created` (`user_id`, `status`, `is_favourite`, `created_at DESC`, `id DESC`)
     - `ix_resources_user_title_sort` (`user_id`, `(lower(COALESCE(NULLIF(btrim(user_title), ''), normalised_url)) COLLATE "C")`, `id`)
   - Do not add a GIN index or duplicated denormalised search column in Stage 07, keeping write amplification and database storage minimal on free-tier PostgreSQL (~24 MB total DB size at 1,000 synthetic rows).

4. **Versioned v2 keyset cursors with owner + context fingerprint.**
   - Encode v2 cursors with a 16-hex SHA-256 `computeSearchContextFingerprint` binding the authenticated `user_id`, canonical `q`, filters, date range, user timezone, and `sort` mode.
   - Store **no** raw query text, titles, or URLs inside the opaque cursor.
   - For title sorts (`title-asc` / `title-desc`), store only the anchor resource UUID and resolve the sort key owner-scoped inside the transaction; deleted or cross-account anchors return `400 INVALID_CURSOR`.
   - Preserve legacy v1 `{ c, i }` cursor decoding solely for default unfiltered `newest`-first requests.

5. **Per-query statement timeout and strict validation.**
   - Set `SET LOCAL statement_timeout = 3000` inside `listResources()` transactions.
   - Bound search input to 200 code points, 800 UTF-8 bytes, and 20 terms; cap multi-tag AND filter at 20 UUIDs; reject unknown query parameters, reversed date ranges, and non-boolean `isFavourite` values.
   - Convert `savedFrom` / `savedTo` calendar dates (`1970-01-01`..`2100-12-31`) to UTC bounds using a coarse-bracketed + binary-search `Intl.DateTimeFormat` algorithm (`localDateMidnightToUtc` / `localDateExclusiveEndToUtc`) that handles ordinary dates, non-hour offsets/DST transitions, ambiguous midnights (earliest instant), skipped midnights (first valid instant of requested local day), skipped full calendar days (empty interval `[d, d+1)`), and the `2101-01-01` exclusive upper sentinel for `2100-12-31`.

6. **Privacy hygiene on client and server.**
   - Add `<meta name="referrer" content="no-referrer" />` in `apps/web/index.html`.
   - Strip `location.search` when redirecting unauthenticated users to `/sign-in?returnTo=...`.
   - Never log raw `?q=` search strings or return them inside API error messages.
   - Attach a non-reversible client-side history scope marker (`__srScope`, never a token or credential) to authenticated `/app` history entries; foreign or unassociated `/app?...` search URLs fail closed to `/app` without showing or sending the prior session's query text.
   - Browser history entries themselves cannot be retroactively erased by JavaScript; this limitation is documented honestly in the Stage 07 handover report.

## Consequences

- **Positive:** Zero new runtime dependencies, zero recurring infrastructure cost, strict RLS + ownership enforcement, deterministic tie-breaking pagination across all 5 sort modes, and instant rollback via `0006` down migration.
- **Trade-offs / Deferred:**
  - Private-note and tag full-text queries at 1,000 rows take ~57–64 ms p50 on the local Windows dev cluster without a GIN index. If production telemetry shows larger per-user libraries or high concurrency, a dedicated ADR can evaluate a trigger-maintained `tsvector` + GIN index.
  - Semantic / vector search (`FR-SEARCH-004`) is deferred to Stage 16.
  - Upcoming-reminder sorting is deferred to Stage 11.
