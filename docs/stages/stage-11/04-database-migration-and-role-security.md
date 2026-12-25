# Stage 11 — Database Migration and Role Security

- **Migration file:** `packages/database/migrations/0013_reminders_and_resource_lifecycle.sql` (strictly additive & reversible; `0001`–`0012` untouched).
- **Readiness marker:** Advances `app.foundation_metadata.stage_version` from `stage-10` to `stage-11` (`down` reverts cleanly to `stage-10`).

## Schema Additions

1. **`app.resources`:**
   - `progress_status text NOT NULL DEFAULT 'unreviewed'` (`CHECK IN ('unreviewed', 'reviewed', 'completed')`)
   - `reviewed_at timestamptz(3)`, `completed_at timestamptz(3)` with consistency check `chk_resources_progress_timestamps`.
   - Index `ix_resources_user_progress (user_id, progress_status, created_at DESC, id DESC)`.
2. **`app.reminders`:**
   - Columns: `id`, `user_id`, `resource_id`, `due_at timestamptz(3)`, `scheduled_timezone`, `status`, `version`, `source`, AI provenance snapshot columns (`source_enrichment_id`, `source_extraction_generation`, `source_deadline_index`, `source_deadline_decision`, `source_deadline_date_iso`, `source_deadline_label`), `completed_at`, `cancelled_at`, `created_at`, `updated_at`.
   - Composite FK `fk_reminders_resource_owner (user_id, resource_id) REFERENCES app.resources (user_id, id) ON DELETE CASCADE`.
   - Owner FK `fk_reminders_user (user_id) REFERENCES app.users (id) ON DELETE CASCADE`.
   - Check constraints: `chk_reminders_terminal_timestamps`, `chk_reminders_ai_provenance`.
   - Partial unique index: `uq_reminders_resource_active (resource_id) WHERE status = 'scheduled'`.
   - Query indexes: `ix_reminders_user_scheduled_due`, `ix_reminders_resource_history`, `ix_reminders_due_dispatch_stage12`.

## RLS and Least-Privilege Grants

- `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` enabled on `app.reminders`.
- All four policies (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) require `user_id = NULLIF(current_setting('app.current_user_id', true), '')`.
- `REVOKE ALL` from `PUBLIC` and from worker roles (`saved_resources_worker`, `saved_resources_test_worker`).
- `GRANT SELECT, INSERT, UPDATE, DELETE` strictly to API runtime roles (`saved_resources_app`, `saved_resources_test_app`).
