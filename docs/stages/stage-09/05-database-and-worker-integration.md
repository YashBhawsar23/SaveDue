# 05 — Database and Worker Integration

## Migration `0009_webpage_extraction.sql`

- Strictly additive; migrations `0001`–`0008` remain byte-for-byte unchanged.
- Advances `app.foundation_metadata.stage_version` to `'stage-09'`.
- Introduces `app.resource_extractions` with composite FK `(user_id, resource_id) -> app.resources(user_id, id) ON DELETE CASCADE`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and **zero** `SECURITY DEFINER` functions.

## Role & Column Least-Privilege Matrix

| Role                                               | `app.resources`                                                                                                                                                                                                                    | `app.resource_extractions`                                                                                                                                                                                                                                               | Other Tables                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| App runtime (`saved_resources_app` / `_test_app`)  | Existing owner RLS CRUD                                                                                                                                                                                                            | `SELECT`, `DELETE` own rows; column-restricted `INSERT`/`UPDATE` for `not_requested`/`queued` scheduling only — **cannot** write `extracted_*`, `site_name`, `language`, `readable_text`, `http_status`, `content_length_bytes`, `word_count`, `extracted_at` (`42501`). | Existing Stage 01–08 grants unchanged.                                                                                 |
| Worker (`saved_resources_worker` / `_test_worker`) | Column-restricted `SELECT (id, user_id, normalised_url)` scoped by RLS to rows with an active, unexpired `running` `resource.extract` job only. Zero access to `user_title`, `user_description`, or other rows (`42501` / 0 rows). | `SELECT` & column-restricted result `UPDATE` scoped by RLS to actively leased `running` `resource.extract` jobs only. Zero `INSERT`/`DELETE`.                                                                                                                            | Zero access to `users`, `sessions`, `accounts`, `personal_notes`, `categories`, `tags`, `rate_limits`, `pgmigrations`. |

## Lock Ordering & Fencing

- **App write routes:** `app.users FOR UPDATE` → `app.resources FOR UPDATE` → `app.resource_extractions FOR UPDATE` → `app.background_jobs` (insert or cancel `queued` only).
- **Worker (`beginExtractionAttempt` / `persistExtractionResult`):** `app.background_jobs FOR UPDATE` (valid lease via `clock_timestamp()`) → `app.resource_extractions FOR UPDATE` (matching `generation` and `active_job_id`; FK `ON DELETE CASCADE` serializes concurrent resource deletion without granting `UPDATE` on `app.resources`) → `app.resources` read-only `SELECT`.
- Zero DB locks or transactions are held during network fetch or HTML parsing.
- Stale, wrong-generation, expired-lease, or deleted-resource writes return `false`/`"stale"` without modifying data or recreating deleted resources.
- Rollout sequence: run `db:migrate` (`0009`) before deploying updated API/worker code.
