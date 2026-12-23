# Stage 07 — Requirements Traceability Matrix (Original `S7-01`–`S7-65`)

| ID    | Requirement                                                   | Implementation / Test Evidence                                                                              | Status       |
| ----- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------ |
| S7-01 | Approved Stage 06 baseline is preserved.                      | `feature-testing` branched from `origin/main` `65cb8c0` (PR #6, CI #21–#23 PASS); Stage 06 E2E PASS         | PASS         |
| S7-02 | Correct feature-testing branch workflow is followed.          | Working strictly on `feature-testing`; no direct commit/merge to `main`                                     | PASS         |
| S7-03 | Existing architecture and dependencies remain appropriate.    | Existing npm workspaces, Fastify, PostgreSQL, React, TanStack Query preserved; zero new runtime deps        | PASS         |
| S7-04 | Zero-cost constraint remains satisfied.                       | Native PostgreSQL `'simple'` FTS only; no Elasticsearch, Algolia, Redis, `pgvector`, or paid services       | PASS         |
| S7-05 | Migrations 0001–0005 remain unchanged.                        | `git diff --stat packages/database/migrations/` empty (0001–0005 untouched byte-for-byte)                   | PASS         |
| S7-06 | New additive migration applies safely.                        | `0006_resource_search.sql` applied to `saved_resources_dev` and `saved_resources_test` (`pending: []`)      | PASS         |
| S7-07 | Existing resource data is preserved during migration.         | Verified in `apps/api/src/search.integration.test.ts` (title + private note preserved across 0006 cycle)    | PASS         |
| S7-08 | Disposable down/re-up migration verification succeeds.        | Verified in `apps/api/src/search.integration.test.ts` (`runMigrationsDown(1)` + `runMigrationsUp`)          | PASS         |
| S7-09 | Readiness requires the correct schema version.                | `health.ts` default `"stage-07"`; `search.integration.test.ts` verifies `stage-05` rejected                 | PASS         |
| S7-10 | Search matches resource titles.                               | `resources-repo.ts` weight `'A'` + `search.integration.test.ts` (`TitleOnlyToken`)                          | PASS         |
| S7-11 | Search matches descriptions.                                  | `resources-repo.ts` weight `'B'` + `search.integration.test.ts` (`DESCONLYTOKEN`)                           | PASS         |
| S7-12 | Search matches URLs.                                          | `resources-repo.ts` weight `'C'` + escaped `ILIKE` fallback + `search.integration.test.ts`                  | PASS         |
| S7-13 | Search matches private notes.                                 | `resources-repo.ts` owner-scoped `personal_notes` subquery + `search.integration.test.ts` + `stage07.spec`  | PASS         |
| S7-14 | Search matches assigned tag names.                            | `resources-repo.ts` owner-scoped `resource_tags`/`tags` subquery + `search.integration.test.ts`             | PASS         |
| S7-15 | Cross-field multi-term matching works.                        | Combined `plainto_tsquery('simple', ...)` + URL fallback AND semantics; `search.integration.test.ts`        | PASS         |
| S7-16 | Search input limits are consistently enforced.                | `search-validation.ts` (200 code points, 800 bytes, 20 terms, 20 tags) + `search-validation.test.ts`        | PASS         |
| S7-17 | Empty, Unicode and punctuation input is handled safely.       | Devanagari/Japanese, punctuation-only empty result, mixed `"Title ! Desc"` skip; `search.integration.test`  | PASS         |
| S7-18 | Category and uncategorised filtering works.                   | `UNCATEGORISED_FILTER_VALUE` + UUID filter in `resources-repo.ts`, `search.integration.test`, `stage07`     | PASS         |
| S7-19 | Single- and multi-tag filtering works.                        | AND `EXISTS` in `resources-repo.ts`; UI 20-tag cap enforced in `SearchFilterBar.tsx` + `stage07.test.tsx`   | PASS         |
| S7-20 | Lifecycle-status filtering works.                             | `status=active\|archived` in `resources-repo.ts`, `search.integration.test.ts`, `SearchFilterBar.tsx`       | PASS         |
| S7-21 | Favourite filtering works.                                    | Strict `"true"\|"false"` `isFavourite` in `resources.ts`, `search.integration.test`, `stage07.test.tsx`     | PASS         |
| S7-22 | Processing-status filtering is correctly bounded.             | `processingStatus` restricted to `"manual"` in `resources.ts` + `search-validation.test.ts`                 | PASS         |
| S7-23 | Saved-date ranges are correct.                                | Inclusive `savedFrom`, exclusive next-day `savedTo` incl. max `2100-12-31`; `search.integration.test.ts`    | PASS         |
| S7-24 | Timezone and date-boundary semantics are documented/tested.   | Coarse-bracket + binary search in `search-validation.ts`; Sao Paulo/Santiago/Apia/Havana/Lord Howe/Kolkata  | PASS         |
| S7-25 | Combined filters return correct results.                      | AND-combined SQL predicates verified in `search.integration.test.ts` and `stage07.spec.ts`                  | PASS         |
| S7-26 | Every supported sort order is deterministic.                  | Allowlisted `newest`/`oldest`/`updated`/`title-asc`/`title-desc` + UUID tie-breaker; `TITLE_SORT_EXPR`      | PASS         |
| S7-27 | Pagination handles equal ordering values correctly.           | Equal `created_at`/`updated_at`/title tie tests in `search.integration.test.ts`                             | PASS         |
| S7-28 | Static multiple-page results have no duplicates or omissions. | Full 2-page pagination sweep across all 5 sorts in `search.integration.test.ts` + 28-item E2E check         | PASS         |
| S7-29 | Invalid and mismatched cursors are rejected safely.           | v2 fingerprint + `decodeDictionaryCursor()` (rejects v2 on `/categories` & `/tags`); deleted anchor `400`   | PASS         |
| S7-30 | Existing unfiltered list behaviour remains compatible.        | Legacy v1 `{ c, i }` accepted on default unfiltered `newest` list; `resources.integration.test.ts` PASS     | PASS         |
| S7-31 | Relevant committed mutations update search membership.        | Title/note/tag rename/archive/delete reflected immediately; `search.integration.test`, `stage07.test/spec`  | PASS         |
| S7-32 | No stale note or tag search data remains after deletion.      | Query-time composition reads live normalized tables; tag delete & note null verified in integration test    | PASS         |
| S7-33 | All user-controlled SQL values are safely parameterised.      | Positional `$n` parameters + `escapeLikeLiteral` with `ESCAPE '\'` + fixed `ORDER BY` allowlist             | PASS         |
| S7-34 | SQL injection regression tests pass.                          | `' OR 1=1 --`, `DROP TABLE`, wildcard/metachar payloads return `200 []`; `search.integration.test.ts`       | PASS         |
| S7-35 | Explicit ownership and RLS remain enforced.                   | `withUserTransaction` + `WHERE resources.user_id = $1`; `resources.integration.test.ts` RLS matrix PASS     | PASS         |
| S7-36 | All search-related joins are owner-scoped.                    | `rt.user_id = resources.user_id`, `t.user_id = rt.user_id`, `n.user_id = resources.user_id`                 | PASS         |
| S7-37 | Cross-account resource search isolation is verified.          | Alice/Bob isolation tested in `search.integration.test.ts` and `stage07.spec.ts`                            | PASS         |
| S7-38 | Cross-account private-note search isolation is verified.      | `BobUniquePrivateNoteToken` returns `[]` for Alice; `NeedleInAliceNote` returns `[]` for Bob                | PASS         |
| S7-39 | Foreign category/tag identifiers disclose no ownership data.  | Foreign `categoryId`/`tagIds` return `200 []` with zero existence disclosure (`search.integration.test`)    | PASS         |
| S7-40 | Search responses omit private note bodies.                    | `resourceSummarySchema` omits `note`; verified in `search.integration.test.ts` and `stage07.spec.ts`        | PASS         |
| S7-41 | Search logs and errors omit private query text.               | `SUPER_PRIVATE_SEARCH_CANARY_987654` absent from Fastify logs; Zod errors never echo raw `q`                | PASS         |
| S7-42 | Search/referrer privacy limitations are documented.           | `no-referrer` meta tag + proxy/access-log & browser-history limitations documented in `11-known-issues...`  | PASS         |
| S7-43 | Library search is server-side.                                | `LibraryPage.tsx` drives `GET /api/resources?...` directly; no client-side filtering over partial pages     | PASS         |
| S7-44 | Search debounce and cancellation behave correctly.            | 300 ms debounce, cancel on Back/Forward/submit/unmount/clear, IME guard; `stage07.test.tsx`                 | PASS         |
| S7-45 | Existing view shortcuts filter the complete library.          | `All`/`Active`/`Favourites`/`Archived` send server-side `status`/`isFavourite` params; `stage07.test.tsx`   | PASS         |
| S7-46 | Filter and sorting controls are functional.                   | Category, multi-tag AND (20 max), timezone date range, 5-mode sort; `SearchFilterBar.tsx` + E2E             | PASS         |
| S7-47 | URL state and Back/Forward navigation work.                   | `search-params.ts` + same-session Back/Forward + reload restoration verified in `stage07.spec.ts`           | PASS         |
| S7-48 | Search and filter changes reset pagination.                   | Distinct `queryKey` per canonical search key + E2E sort change after `Load more` resets to 25 + `Load more` | PASS         |
| S7-49 | Loading, no-match, empty and error states are accurate.       | Skeleton, empty library, no-match, `INVALID_CURSOR`, `Load more` retry verified in `stage07.test.tsx`       | PASS         |
| S7-50 | Query caches are correctly account- and context-scoped.       | `UserQueryProvider` keyed by session + `resourceSearchList(userId, canonicalKey)` + tag rename invalidate   | PASS         |
| S7-51 | Stale search responses cannot overwrite current results.      | Deferred slow-response test in `stage07.test.tsx` confirms newer query wins                                 | PASS         |
| S7-52 | Account changes cannot expose previous-user search data.      | `__srScope` + dirty-nav `fromScope`/`targetScope` preserve + Alice→Bob & BroadcastChannel tests (`stage07`) | PASS         |
| S7-53 | Bulk selection cannot target hidden previous results.         | Selection and bulk snapshot reset immediately when `searchKey` changes; `stage07.test.tsx` & `stage07.spec` | PASS         |
| S7-54 | Existing Stage 06 functionality remains intact.               | `auth.spec.ts` and `stage06.spec.ts` (main + R2) all PASS                                                   | PASS         |
| S7-55 | Search controls are keyboard accessible.                      | Labelled inputs, focus indicators, `Escape` closes mobile modal, IME Enter guard; `08-keyboard-focus.png`   | PASS         |
| S7-56 | Responsive layouts pass all required viewport checks.         | `1440×900`, `1024×768`, `768×1024`, `390×844`, `320×568` zero horizontal overflow in `stage07.spec.ts`      | PASS         |
| S7-57 | No serious or critical axe-core violations remain.            | Zero violations across Stage 03, Stage 06, and Stage 07 scans (incl. `target-size` fix)                     | PASS         |
| S7-58 | Search performance is benchmarked using synthetic data.       | Expanded repo + HTTP API + concurrency + 20-term benchmark in `07-performance-and-query-plan-report.md`     | PASS         |
| S7-59 | Index selection is justified by actual query plans.           | `EXPLAIN (ANALYZE, BUFFERS)` confirms `ix_resources_user_title_sort` & `ix_resources_user_updated_id` use   | PASS         |
| S7-60 | Database queries and response sizes remain bounded.           | `limit <= 100`, `statement_timeout = 3000`, `gcTime: 2m`, max payload ~41 kB on 25-row rich page            | PASS         |
| S7-61 | Frontend bundle size is measured against the target.          | `index-ZpPpv_y3.js` `484.96 kB` (`129.40 kB` gzip), CSS `30.80 kB` (`6.63 kB` gzip)                         | PASS         |
| S7-62 | All applicable local regression gates pass.                   | `check`, `test:coverage`, `audit`, `db:status`, `integration`, `e2e`, `dev:worker`, `diff --check`          | PASS         |
| S7-63 | Documentation and ADRs are complete.                          | ADR-0018, roadmap, Stage 07 reports `01`–`13`, and 8 screenshots complete                                   | PASS         |
| S7-64 | Secure review archive passes actual entry/content validation. | `F:\saved-resources-stage-07-r2-review.zip` verified via `scripts/review-archive.mjs --stage 07-r2`         | PASS         |
| S7-65 | Remote push, pull-request and post-merge CI are verified.     | Pending project-owner authorisation to commit and push                                                      | NOT VERIFIED |
