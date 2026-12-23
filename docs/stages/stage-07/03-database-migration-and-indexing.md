# Stage 07 — Database Migration and Indexing

## 1. Migration `0006_resource_search.sql`

- **Path:** `packages/database/migrations/0006_resource_search.sql`
- **Previous migrations:** `0001` through `0005` remain unmodified byte-for-byte.
- **Type:** Additive only (no destructive DDL, no table rewrites, no new extensions).
- **Readiness marker:** Advances `app.foundation_metadata.stage_version` from `'stage-05'` to `'stage-07'`.
- **Default readiness check:** `packages/database/src/health.ts` updated to require `"stage-07"`.

## 2. Indexes Added on `app.resources`

| Index Name                             | Definition                                                                                    | Purpose                                          | Size at 1,000 Rows                            |
| -------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------- |
| `ix_resources_user_updated_id`         | `(user_id, updated_at DESC, id DESC)`                                                         | Deterministic `updated` sort & keyset pagination | 304 kB                                        |
| `ix_resources_user_status_fav_created` | `(user_id, status, is_favourite, created_at DESC, id DESC)`                                   | Filtered `Active`/`Archived`/`Favourites` lists  | 416 kB                                        |
| `ix_resources_user_title_sort`         | `(user_id, (lower(COALESCE(NULLIF(btrim(user_title), ''), normalised_url)) COLLATE "C"), id)` | Deterministic `title-asc` / `title-desc` sort    | See `07-performance-and-query-plan-report.md` |

Existing indexes preserved: `resources_pkey` (232 kB), `ix_resource_category` (16 kB), `ix_resources_user_created_id` (704 kB), `uq_resource_owner` (616 kB), `uq_resources_user_normalised_url` (872 kB).

## 3. Rollback Verification

The `down` migration drops only the three Stage 07 indexes and restores `app.foundation_metadata.stage_version` to `'stage-05'`. Down/re-up rollback was verified on a disposable database inside `apps/api/src/search.integration.test.ts` without touching `saved_resources_dev` or `saved_resources_test`.
