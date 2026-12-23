-- Up Migration
-- Stage 07: Search, Filters, Sorting and Deterministic Pagination.
-- Strictly additive; migrations 0001 through 0005 remain byte-for-byte unchanged.
--
-- Design summary:
-- - Owner-scoped query-time tsvector composition using the explicit 'simple'
--   PostgreSQL configuration avoids triggers, denormalised search tables, stale
--   documents, and background synchronisation across notes/tags/bulk updates.
-- - Minimal B-tree indexes target actual Stage 07 sort and filter access paths
--   within the authenticated user's owner-bounded partition.
-- - Existing RLS (ENABLE + FORCE), foreign keys, least-privilege roles, and
--   user data remain completely unchanged.

-- Sort by most recently updated (`updated_at DESC, id DESC`).
CREATE INDEX IF NOT EXISTS ix_resources_user_updated_id
  ON app.resources (user_id, updated_at DESC, id DESC);

-- Server-side lifecycle status & favourite filter views ordered newest-first.
CREATE INDEX IF NOT EXISTS ix_resources_user_status_fav_created
  ON app.resources (user_id, status, is_favourite, created_at DESC, id DESC);

-- Deterministic case-normalised title ordering with URL fallback for untitled resources.
-- Note: expression matches SQL ORDER BY in resources-repo.ts exactly so PostgreSQL can
-- satisfy title-asc/title-desc scans cleanly with id tie-breaker.
CREATE INDEX IF NOT EXISTS ix_resources_user_title_sort
  ON app.resources (
    user_id,
    (lower(COALESCE(NULLIF(btrim(user_title), ''), normalised_url)) COLLATE "C"),
    id
  );

-- Advance readiness marker to Stage 07 safely via migration.
UPDATE app.foundation_metadata
SET stage_version = 'stage-07', applied_at = now()
WHERE id = 1;

-- Down Migration
-- Removes ONLY Stage 07 search/sort indexes and restores stage-05 readiness marker.
-- All resources, categories, tags, notes, and accounts remain intact.
UPDATE app.foundation_metadata
SET stage_version = 'stage-05', applied_at = now()
WHERE id = 1;

DROP INDEX IF EXISTS app.ix_resources_user_title_sort;
DROP INDEX IF EXISTS app.ix_resources_user_status_fav_created;
DROP INDEX IF EXISTS app.ix_resources_user_updated_id;
