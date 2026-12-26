# Stage 13 — Dashboard Architecture and Data Model

## 1. Zero-Migration Reuse of Approved Schema

Stage 13 introduces **zero** database migrations. Migrations `0001` through `0014` remain byte-for-byte unchanged (`stage_version` remains `stage-12`). All dashboard views derive directly from existing owner-scoped, `FORCE RLS`-protected tables:

- `app.user_preferences` (`timezone`, `ai_enrichment_enabled`)
- `app.resources` (`status`, `progress_status`, `is_favourite`, `user_title`, `original_url`, `normalised_url`, `category_id`, `version`, `created_at`, `updated_at`)
- `app.categories` (`name` for preview display only)
- `app.resource_extractions` (`extraction_status`, `last_error_code`, `updated_at`)
- `app.resource_enrichments` (`enrichment_status`, `last_error_code`, `updated_at`)
- `app.reminders` (`id`, `resource_id`, `due_at`, `scheduled_timezone`, `status`, `version`, `source`)
- `app.notifications` (`id`, `resource_id`, `reminder_id`, `kind`, `title`, `due_at`, `scheduled_timezone`, `read_at`, `created_at`)

## 2. Snapshot Consistency Model

`getDashboardSnapshot()` in `packages/database/src/dashboard-repo.ts` opens a single read-only PostgreSQL transaction:

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT set_config('app.current_user_id', $1, true);
```

This guarantees that every count tile and every preview list observes the exact same database snapshot and server clock (`clock_timestamp()`) with:

- Zero row locks
- Zero writes or side effects
- Zero leaked session-local GUC state on pooled connections (`is_local = true`)
- Explicit `ROLLBACK` and connection destruction (`client.release(true)`) if any query fails

## 3. Non-Conflated Counting Rules

- **Lifecycle counts (`summary`):**
  - `activeResources`: `status = 'active'`
  - `archivedResources`: `status = 'archived'`
  - `unreviewedResources`, `reviewedResources`, `completedResources`: active resources partitioned by `progress_status`
  - `favourites`: active resources with `is_favourite = true`
- **Reminder counts (`summary`):**
  - Uses the exact Stage 11 boundary against transaction snapshot `server_time`:
    - `overdueReminders`: scheduled reminders on active resources where `due_at <= server_time`
    - `upcomingReminders`: scheduled reminders on active resources where `due_at > server_time`
- **Processing counts (`summary.processingActive` & `processing`):**
  - A resource with **both** an active extraction (`queued`/`processing`) and an active enrichment (`queued`/`processing`) is counted **once** in `summary.processingActive` / `processing.activeTotal`.
  - Breakdown fields (`extractionWaiting`, `extractionCompleted`, `extractionFailedOrLimited`, `enrichmentWaiting`, `enrichmentCompleted`, `enrichmentFailed`, `enrichmentQuotaLimited`, `enrichmentDisabled`, `manualResources`) report each stage's actual state independently without double-counting.
- **Notifications (`summary.unreadNotifications`):**
  - Counts unread notifications (`read_at IS NULL`) without mutating any row.

## 4. Field Allow-Listing

Dashboard previews intentionally omit:

- `app.resources` private note bodies
- `app.resource_extractions.readable_text` and raw HTML/metadata blobs
- `app.resource_enrichments.summary`, suggestions, uncertainty notes, and prompts
- Credentials, session tokens, unsubscribe tokens, and internal job lease/fence tokens
