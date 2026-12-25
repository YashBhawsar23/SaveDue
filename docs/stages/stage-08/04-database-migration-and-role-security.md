# 04 — Database Migration and Role Security

## 1. Additive Migration (`0007_background_jobs.sql`)

- Preserves migrations `0001`–`0006` byte-for-byte.
- Creates `app.background_jobs` owned by `saved_resources_migrator` / `saved_resources_test_migrator`.
- Enforces:
  - `job_type` regex (`^[a-z][a-z0-9_.:-]{1,63}$`).
  - `idempotency_key` length/trim/byte bounds (`<= 128` chars, `<= 256` UTF-8 bytes).
  - `last_error_code` uppercase sanitised code (`^[A-Z0-9_]{2,64}$`).
  - `payload` JSON object `<= 4096` UTF-8 bytes (no HTML, private notes, passwords, or tokens).
  - `UNIQUE (user_id, idempotency_key)` for owner-scoped deduplication.
  - `FOREIGN KEY (user_id, resource_id) REFERENCES app.resources(user_id, id) ON DELETE CASCADE` preventing cross-account associations and cascading resource/bulk/account deletions atomically.
- Advances `app.foundation_metadata.stage_version` to `'stage-08'`.
- Down migration restores `'stage-07'` and drops `app.background_jobs` (explicit warning: discards queued work).

## 2. Targeted Partial Indexes

| Index                            | Definition                                                                           | Purpose                                        |
| -------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `ix_bg_jobs_claim_due`           | `(run_at ASC, created_at ASC, id ASC) WHERE status = 'queued'`                       | Deterministic due-job claiming (`SKIP LOCKED`) |
| `ix_bg_jobs_expired_lease`       | `(lease_expires_at ASC, id ASC) WHERE status = 'running'`                            | Fast expired-lease reclamation                 |
| `ix_bg_jobs_user_status_created` | `(user_id, status, created_at DESC, id DESC)`                                        | Owner queries & `app.users` delete cascade     |
| `ix_bg_jobs_resource`            | `(user_id, resource_id) WHERE resource_id IS NOT NULL`                               | Composite FK cascade & resource lookup         |
| `ix_bg_jobs_terminal_retention`  | `(completed_at ASC, id ASC) WHERE status IN ('succeeded','dead_letter','cancelled')` | Bounded terminal cleanup                       |

## 3. Least-Privilege Role Matrix (No `SECURITY DEFINER`)

`ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` are enabled on `app.background_jobs`. Zero `SECURITY DEFINER` functions are used.

| Role                                      | `app.background_jobs` Privileges                                                                                                                                                                                                | Access to Auth / User / Resource / Notes / `pgmigrations`                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `saved_resources_app` / `_test_app`       | `SELECT`, `INSERT` (forced `queued`, zero lease/attempt), `UPDATE (status, completed_at, updated_at)` (`queued` → `cancelled` own rows only). **Direct `DELETE` revoked in migration `0008`** (FK cascades run as table owner). | Existing Stage 03–07 scoped policies unchanged                                 |
| `saved_resources_worker` / `_test_worker` | `SELECT`, `UPDATE` (execution/lease columns only — **no** `user_id`/`resource_id`/`job_type`/`payload`/`idempotency_key`/`max_attempts`/`requested_run_at`/`request_schedule_kind`), `DELETE` (terminal rows only via RLS)      | **DENIED (`42501`)** on all 12 tables (`SELECT` on `foundation_metadata` only) |
| `PUBLIC`                                  | `REVOKE ALL`                                                                                                                                                                                                                    | `REVOKE ALL`                                                                   |

## 4. Additive Migration `0008_background_jobs_idempotency.sql`

- Preserves migrations `0001`–`0007` byte-for-byte.
- Adds nullable `requested_run_at timestamptz(3)` and `request_schedule_kind text` (`'immediate' | 'scheduled' | NULL` for legacy rows — zero fabricated history) with `chk_bg_jobs_req_schedule` and `chk_bg_jobs_req_schedule_kind`.
- Revokes direct `DELETE` on `app.background_jobs` from `saved_resources_app` / `saved_resources_test_app` (drops `pol_bg_jobs_app_delete`).
- Keeps `app.foundation_metadata.stage_version = 'stage-08'`. Reversible down migration restores exact `0007` state while preserving all queue rows.
