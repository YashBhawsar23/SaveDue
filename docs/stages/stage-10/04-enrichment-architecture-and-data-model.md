# Stage 10 — Enrichment Architecture and Data Model

## 1. End-to-End Flow

```mermaid
flowchart LR
  U["Authenticated User"] -->|PATCH /api/ai/preferences| API["apps/api (no AI keys)"]
  U -->|POST /api/resources/:id/enrichment| API
  API -->|"RLS + admit_enrichment_capacity"| DB[("PostgreSQL 18.6")]
  W["apps/worker (resource.enrich)"] -->|beginEnrichmentAttempt| DB
  W -->|"buildAllowlistedAiInput + sensitive scan"| G["Guardrails"]
  G -->|"reserve_ai_budget (advisory lock)"| DB
  W -->|"POST JSON schema (no DB lock)"| P["AI Adapter (disabled / groq / test-deterministic)"]
  P -->|"Strict Zod + byte cap + date check"| V["validateAndNormalizeAiOutput"]
  V -->|"persistEnrichmentSuccess (fenced CAS)"| DB
  U -->|POST .../suggestions| API
  API -->|"reviewEnrichmentSuggestion (CAS)"| DB
```

### Architectural Invariants

1. **Zero AI keys or outbound AI calls in `apps/api`:** API handlers only validate ownership/consent, check capacity, enqueue `resource.enrich` jobs, read stored enrichment records, and apply explicit user suggestion reviews.
2. **Zero DB locks held during external HTTP calls:** `beginEnrichmentAttempt`, `reserveAiBudget`, and `persistEnrichmentSuccess` execute as short, deadline-bounded fenced transactions around the external provider request.
3. **Strict separation of user vs. AI data (`FR-RESOURCE-010`):** AI outputs live exclusively in `app.resource_enrichments` and never modify `app.resources` unless the owner explicitly confirms a specific suggestion.
4. **URL-change invalidation:** Updating a resource URL inside `packages/database/src/extractions-repo.ts` (`resetExisting && !preserveExistingResult`) cancels queued `resource.enrich` jobs and deletes stale `app.resource_enrichments` rows so old summaries never bleed onto a new URL.

## 2. Database Schema (`0011_ai_enrichment.sql` & `0012_ai_enrichment_remediation.sql`)

Migrations `packages/database/migrations/0011_ai_enrichment.sql` and `0012_ai_enrichment_remediation.sql` are strictly additive and fully reversible (keeping `stage_version = 'stage-10'`; `0011` reverts to `stage-09`). Migrations `0001`–`0011` remain byte-for-byte unchanged in Stage 10-R.

### 2.1 Stage 10-R Additions (`0012_ai_enrichment_remediation.sql`)

- **`app.resource_extractions`:** Adds `auto_enrichment_pending boolean NOT NULL DEFAULT false` and `auto_enrichment_checked_gen integer NOT NULL DEFAULT 0`. `persistExtractionResult()` sets `auto_enrichment_pending = true` only when a newly extracted row has `extraction_status IN ('extracted', 'limited')` and `readable_text >= 20` chars (never backfilling historical rows).
- **`app.ai_usage_ledger.window_kind`:** Expands `CHECK` constraint to include `'global_tokens_minute'` and `'global_tokens_day'`.
- **Additional minimal `SECURITY DEFINER` functions (`SET search_path = pg_catalog, app`, `worker_role` only):**
  - `app.reserve_ai_budget_v2(...)` — acquires `pg_advisory_xact_lock(910001001)` **before** reading `clock_timestamp()`, then atomically checks & reserves all 5 buckets (`global_minute`, `global_day`, hashed `user_day`, `global_tokens_minute`, `global_tokens_day`).
  - `app.schedule_auto_enrichment(...)` — canonical lock order `app.users -> app.resources -> app.resource_extractions -> app.resource_enrichments -> advisory lock 910001002 -> app.background_jobs`; uses `enrich:<resourceId>:x<extGen>:auto` so crash recovery and concurrent triggers never duplicate jobs or conflict with URL changes.
  - `app.reconcile_auto_enrichments(...)` — bounded crash-recovery reconciler for newly extracted rows where `auto_enrichment_pending = true`.
- **Idempotency keys:** Manual requests use `enrich:<resourceId>:x<extGen>:m:<enrichmentId>` and embed `enrichmentId` in job payload; automatic post-extraction scheduling uses `enrich:<resourceId>:x<extGen>:auto`. Neither can collide with historical jobs after URL changes or deleted enrichment rows.

### 2.1 `app.user_preferences.ai_enrichment_enabled`

- `boolean NOT NULL DEFAULT false` — opt-in consent per user.
- Disabling consent via `updateUserAiPreferences()` atomically cancels pending queued `resource.enrich` jobs for that user.

### 2.2 `app.resource_enrichments`

- `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`.
- Composite foreign key `(user_id, resource_id)` → `app.resources(user_id, id) ON DELETE CASCADE` and `(user_id)` → `app.users(id) ON DELETE CASCADE`.
- Columns cover lifecycle (`enrichment_id`, `enrichment_status`, `generation`, `source_extraction_generation`, `active_job_id`, `last_error_code`, `requested_at`, `started_at`, `completed_at`, `updated_at`), provenance (`provider`, `model`, `prompt_version`, `schema_version`, `is_synthetic`), structured outputs (`suggested_title`, `summary`, `purpose`, `purpose_detail`, `category_suggestions`, `tag_suggestions`, `next_actions`, `deadline_candidates`, `uncertainty_notes`), and user review history (`suggestion_reviews`).
- Indexed on `(user_id, enrichment_status)` and partial index on `active_job_id WHERE active_job_id IS NOT NULL`.

### 2.3 `app.ai_usage_ledger`

- `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`.
- Stores strictly `(id, window_kind, window_key, reserved_count, created_at, expires_at)` with `UNIQUE (window_kind, window_key)`.
- `window_kind` ∈ `('global_minute', 'global_day', 'user_day')`.
- Per-user keys store **`'u:' || encode(sha256(convert_to(p_user_id, 'UTF8')), 'hex') || ':' || day_key`** — zero raw user IDs, prompts, URLs, or webpage content.

### 2.4 Minimal `SECURITY DEFINER` Functions (`SET search_path = pg_catalog, app`)

| Function                                                 | Granted Role       | Advisory Lock | Purpose                                                                                                              |
| -------------------------------------------------------- | ------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `app.admit_enrichment_capacity(integer)`                 | `app_role` only    | `910001002`   | Returns boolean indicating whether global live (`queued`/`running`) `resource.enrich` jobs remain below cap          |
| `app.reserve_ai_budget(text, integer, integer, integer)` | `worker_role` only | `910001001`   | Atomically checks & increments `global_minute`, `global_day`, and hashed `user_day` buckets before provider dispatch |
| `app.cleanup_ai_usage_ledger(integer)`                   | `worker_role` only | —             | Deletes expired ledger rows in bounded batches (1..5000) during worker cleanup mode                                  |

All three functions `REVOKE ALL ... FROM PUBLIC` and cross-role `REVOKE ALL` ensures `app_role` cannot call budget/cleanup functions and `worker_role` cannot call capacity admission.

## 3. Role Separation & Least-Privilege Grants

| Table                      | `app_role`                                                                                                                                                                                                                                                                                                                                                                                    | `worker_role`                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.resource_enrichments` | `SELECT`, `DELETE`; `INSERT`/`UPDATE` restricted strictly to lifecycle & `suggestion_reviews` columns (cannot write `provider`, `model`, `summary`, `suggested_title`, `category_suggestions`, `tag_suggestions`, `next_actions`, `deadline_candidates`, `uncertainty_notes`, `completed_at`, `is_synthetic`). `INSERT WITH CHECK` enforces `is_synthetic = false` and NULL AI output fields. | `SELECT` + result-column `UPDATE` only (cannot `INSERT`, `DELETE`, or mutate `suggestion_reviews`), scoped strictly to actively leased running `resource.enrich` jobs (`lease_expires_at > clock_timestamp()`). |
| `app.user_preferences`     | Existing owner RLS                                                                                                                                                                                                                                                                                                                                                                            | Narrow column-restricted `SELECT (user_id, ai_enrichment_enabled)` scoped strictly to actively leased running `resource.enrich` jobs (`timezone` and all other columns return `42501`).                         |
| `app.resource_extractions` | Existing owner RLS                                                                                                                                                                                                                                                                                                                                                                            | Existing policy expanded from `('resource.extract')` to `('resource.extract', 'resource.enrich')`, still requiring active unexpired lease.                                                                      |
| `app.ai_usage_ledger`      | No direct access                                                                                                                                                                                                                                                                                                                                                                              | No direct access (only via `reserve_ai_budget` & `cleanup_ai_usage_ledger`).                                                                                                                                    |

## 4. API Surface (`apps/api/src/enrichment-routes.ts`)

All endpoints return explicit `Cache-Control: no-store` and `Pragma: no-cache`, require verified auth (`requireVerifiedAuth`), and enforce `enforceOriginCheck` on every mutating method:

- `GET /api/ai/preferences` — Read user opt-in preference + `serverAiAvailable`.
- `PATCH /api/ai/preferences` — Toggle `aiEnrichmentEnabled`; disabling returns `cancelledJobs` count.
- `GET /api/resources/:resourceId/enrichment` — Read status, provenance, suggestions, local matches, and review state.
- `POST /api/resources/:resourceId/enrichment` — Queue async `resource.enrich` job (`202`), checking server enabled, user consent, ready non-empty extraction, cooldown, and capacity.
- `POST /api/resources/:resourceId/enrichment/suggestions` — Explicitly accept, reject, or review a specific suggestion with `expectedEnrichmentId` + `expectedVersion` optimistic concurrency (`409` on stale state).
