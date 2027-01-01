# Stage 23 — Search, Sorting, Notifications, and Backward Compatibility

## 1. Zero-Migration Summary API & No N+1 Queries

All existing PostgreSQL queries already `LEFT JOIN` `app.resource_extractions e`. Stage 23 simply projects `e.extracted_title` without adding tables, migrations, or extra queries:

- `packages/shared/src/extraction-schemas.ts`: added `title: z.string().nullable()` to `extractionSummarySchema`.
- `packages/database/src/resources-repo.ts`: moved `e.extracted_title AS ext_title` into `SUMMARY`.
- `packages/database/src/dashboard-repo.ts` & `packages/shared/src/dashboard.ts`: exposed optional `extractedTitle` on recent, favourites, inbox, processing, and reminder previews.
- `packages/database/src/related-resources-repo.ts` & `packages/shared/src/intelligence.ts`: exposed optional `extractedTitle` on related resource items.
- `packages/database/src/reminders-repo.ts` & `packages/shared/src/reminders-schemas.ts`: exposed optional `extractedTitle` on reminder list items.

## 2. Search, Sorting & Keyset Pagination (`resources-repo.ts`)

- **`SEARCH_DOC_EXPR`:** Added `setweight(to_tsvector('simple', COALESCE(e.extracted_title, '')), 'A')` so full-text search locates resources by their extracted title alongside `user_title`, description, URL, tags, and private notes.
- **`TITLE_SORT_EXPR`:** Updated to `lower(COALESCE(NULLIF(btrim(resources.user_title), ''), NULLIF(btrim(e.extracted_title), ''), resources.normalised_url)) COLLATE "C"` so `title-asc` and `title-desc` order by effective title.
- **Cursor anchor query:** Added `LEFT JOIN LATERAL` for `e` inside the `title-asc`/`title-desc` cursor anchor lookup so keyset pagination remains lossless and consistent with sorting.
- **URL-slug sorting note:** Pure URL-slug fallback sorting in SQL would require duplicating slug parsing inside PostgreSQL or storing generated titles in a new column; deferred to preserve zero-migration scope and avoid unnecessary complexity.

## 3. Existing Resources, Notifications & Emails

- **Previously saved resources with `extracted_title`:** Immediately display meaningful titles across Library, Dashboard, Detail, Reminders, and Related Resources with zero re-saving or bulk backfill jobs.
- **Failed retries:** Existing `preservePriorOnFailure` logic retains previously valid `extracted_title` on failed same-URL retries.
- **URL changes:** Existing `resetExisting` logic deletes stale extraction rows (including `extracted_title`) and cancels pending jobs when a URL changes.
- **In-app notifications & emails:** `notifications-repo.ts` and `dashboard-repo.ts` dynamically resolve stored `'Saved link'` notification snapshots on read using `resolveResourceDisplayTitle()` (clamped to `240` code points), and `buildReminderEmailTemplate()` reuses `resolveResourceDisplayTitle()` so emails show meaningful URL-slug titles when neither manual nor extracted title is present.
