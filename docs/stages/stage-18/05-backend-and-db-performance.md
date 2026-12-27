# Stage 18 — Backend and Database Performance Assessment

## Implemented Optimisations

1. **Additive Migration [0018_stage18_performance_indexes.sql](file:///F:/saved-resources/packages/database/migrations/0018_stage18_performance_indexes.sql):**
   - `ix_res_ext_pending_auto_enrich` — partial index on `app.resource_extractions (updated_at ASC, resource_id ASC)` for pending auto-enrichment reconciliation.
   - `ix_bg_jobs_active_type_user` — partial index on `app.background_jobs (job_type, user_id)` where `status IN ('queued', 'running')`.
   - `ix_verifications_value` — btree index on `app.verifications (value)` for password reset/change and account-delete cleanup.
   - `ix_sessions_created_at` — btree index on `app.sessions (created_at ASC)` for expired/aged session cleanup.
   - `ix_notifications_user_resource`, `ix_notifications_reminder`, `ix_notif_deliveries_user_resource` — FK cascade lookup indexes.
   - `ix_resources_user_active_progress_created` — partial index supporting dashboard inbox preview.
   - `ix_email_unsub_tokens_revoked_at` — partial index for revoked unsubscribe token cleanup.
   - Verified clean-from-zero (`0001`–`0018`), reversible `0018+0017` rollback, `0016` forward-only refusal, and `0017+0018` re-apply via `scripts/verify-migration-history.mjs`.
2. **`LEFT JOIN LATERAL (... LIMIT 1)` in [resources-repo.ts](file:///F:/saved-resources/packages/database/src/resources-repo.ts):**
   - Replaced 10–18 correlated subqueries across `SUMMARY` and `DETAIL` with fenced `LIMIT 1` lateral joins (`active_rem`, `pn`, `e`, `j`), and reused `e`/`j` in the `extractionStatus` filter.
   - **Critical stale-stats lesson captured:** Plain `LEFT JOIN` hit `2,579` buffer hits (`27.6 ms`) and un-fenced `LEFT JOIN LATERAL` hit `507,587` buffer hits (`352.7 ms`) on 1,000 un-analyzed rows in `organisation.integration.test.ts`. Adding `LIMIT 1` inside each lateral subquery dropped it to **`1.169 ms` and `237` buffer hits** (`Index Only Scan` on `personal_notes_pkey` and `resource_tags_pkey`).
3. **Indexed `UNION ALL` in [dashboard-repo.ts](file:///F:/saved-resources/packages/database/src/dashboard-repo.ts) Query 5:**
   - Replaced `ORDER BY (n.read_at IS NOT NULL) ASC` (which sorted all user notifications) with two bounded index-backed branches (`read_at IS NULL LIMIT $2` + `read_at IS NOT NULL LIMIT $2`).
   - At 10k resources (5k notifications): **`12.177 ms` / `1,344` hits (`hasSeqScan: true`) → `0.137 ms` / `36` hits (`hasSeqScan: false`)** — **88.9× faster, 97.3% fewer buffer hits**.
4. **Pre-aggregated shared tags & deferred `array_agg` in [related-resources-repo.ts](file:///F:/saved-resources/packages/database/src/related-resources-repo.ts):**
   - Replaced per-candidate correlated `count(*)` tag probes with a single `shared_tag_counts` CTE and deferred `array_agg(tag_id)` until after `WHERE total_score > 0` and `LIMIT $6`.
   - Honest note: query-time `to_tsvector()` over 10k active resources still dominates (~`646–807 ms`); storing a generated `tsvector` + GIN index remains deferred until real user libraries approach multi-thousand scale.
5. **Single round-trip transaction timeout refresh in [jobs-repo.ts](file:///F:/saved-resources/packages/database/src/jobs-repo.ts):**
   - Combined `SET LOCAL statement_timeout` and `SET LOCAL lock_timeout` into one `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $1, true)` query, cutting timeout round-trips in half (verified in `jobs-deadline.test.ts`: 10 → 7 SQL statements with exact `["80ms"]` / `["35ms"]` budget args).
6. **Avoided duplicate URL parsing in [resources-routes.ts](file:///F:/saved-resources/apps/api/src/resources-routes.ts):**
   - Skips the second `evaluateExtractionUrlEligibility` call when `eligDefault.eligible` is already `true`.
