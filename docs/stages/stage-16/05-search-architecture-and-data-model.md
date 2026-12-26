# Stage 16 — Search Architecture and Data Model

## 1. Existing Data Model Preserved

- **Zero new database migrations.** Migrations `0001` through `0014` remain byte-for-byte unchanged.
- No `pgvector` extension, no vector columns, no duplicate quota tables, and no unapproved saved-search tables were added.

## 2. Stage 16 Related-Resource Architecture

- **Shared contract:** [`packages/shared/src/intelligence.ts`](file:///F:/saved-resources/packages/shared/src/intelligence.ts)
  - `relatedResourcesQuerySchema` (`limit`: integer `1..10`, default `5`)
  - `relatedResourceItemSchema` (safe public projection only; omits private notes, extracted body text, and raw vectors)
  - `relatedResourcesResponseSchema` (`method: "deterministic_metadata_and_lexical"`)
- **Database repository:** [`packages/database/src/related-resources-repo.ts`](file:///F:/saved-resources/packages/database/src/related-resources-repo.ts)
  - Executes **two parameterised SELECT statements** inside one `withUserTransaction(pool, userId, ..., { isolationLevel: "REPEATABLE READ", readOnly: true })` transaction so source metadata, source tags, and candidate scoring observe a single consistent PostgreSQL MVCC snapshot under `FORCE RLS`.
  - Explicit `user_id = $1` predicates on every CTE and join.
  - Excludes source resource, archived resources, and other users' resources.
  - Bracket-aware hostname normalisation (`extractNormalizedHostname()` + `buildHostnameSql()`): handles domains, leading `www.` stripping (non-IP domains only), port stripping on IPv4/domains, punycode IDNs, and bracketed IPv6 literals (`[2001:db8::1]:8443` → `[2001:db8::1]`) without colon-prefix collisions.
  - Scoring weights (transparent & deterministic):
    - `+4.0` per shared tag
    - `+3.0` same category (`category_id`)
    - `+2.0` same normalised hostname (from `normalised_url`)
    - `LEAST(4.0, ts_rank_cd(...) * 2.0)` lexical overlap strictly over **account-private metadata processed locally inside PostgreSQL** (`user_title`, `user_description`, `extracted_title`) — **personal notes (`app.personal_notes`) excluded**
  - Tie-breaking: `score DESC, updated_at DESC, id DESC`.
- **API endpoint:** `GET /api/resources/:resourceId/related?limit=5` in [`apps/api/src/resources-routes.ts`](file:///F:/saved-resources/apps/api/src/resources-routes.ts)
  - Enforces `requireVerifiedAuth`, `readRateRule`, UUID validation, expected-session-context verification (`x-sr-expected-user-id` / `x-sr-expected-session-id` → `409 SESSION_CONTEXT_MISMATCH`), `cache-control: no-store`, and returns `404` for missing or foreign-owned source resources.

## 3. Smart Collections & Usage Metering Evaluation

- **Smart collections:** Existing Stage 13 dashboard views (`Recent`, `Favourites`, `Inbox / Unreviewed`, `Upcoming`, `Overdue`) plus Stage 07 library filters already satisfy deterministic review/upcoming/recent/topic slices without duplicating UI or creating new tables.
- **Usage metering:** Reuses existing Stage 10 `app.ai_usage_ledger` and atomic `app.reserve_ai_budget()` (SHA-256 hashed user bucket keys, zero prompt/content storage).
