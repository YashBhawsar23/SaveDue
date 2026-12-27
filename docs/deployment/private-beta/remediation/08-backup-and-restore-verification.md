# 08 — Backup and Restore Verification

## 1. Local PostgreSQL 18.6 Backup and Restore Drill (`DEPLOY-08`)

Executed via isolated disposable databases (`saved_resources_managed_drill_src_test` → `saved_resources_managed_drill_restore_test`) and disposable least-privilege roles (`sr_drill_migrator`, `sr_drill_app`) on local PostgreSQL `18.6` (`127.0.0.1:55432`). No development or test databases were modified, and temporary dumps/databases/roles were removed immediately after verification.

### Procedure

1. Provisioned restricted non-superuser roles matching `sql/01-provision-managed-pg-roles.sql`.
2. Executed migrations `0001_foundation_schema` through `0006_resource_search` via `sr_drill_migrator` using a single identity-verified `pg.Client`.
3. Seeded synthetic multi-user records (Alice and Bob: resource, category, tag, resource-tag link, personal note) via `sr_drill_app` inside `withUserTransaction`.
4. Dumped schema `app` using `C:\Program Files\PostgreSQL\18\bin\pg_dump.exe --format=custom --schema=app --no-password`.
5. Restored into `saved_resources_managed_drill_restore_test` using `pg_restore.exe --exit-on-error --single-transaction --no-password`.
6. Audited ownership, RLS flags, runtime privilege denials, and cross-account isolation against the restored database.

### Recorded Drill Results

| Check                                                         | Observed Result                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Applied migrations (source)                                   | `6` (`0001`–`0006`)                                                                |
| `pg_dump` custom archive size                                 | `47,496` bytes                                                                     |
| Restored `app.foundation_metadata.stage_version`              | `stage-07`                                                                         |
| Restored `app.pgmigrations` row count                         | `6`                                                                                |
| Runtime `SELECT` on `app.pgmigrations` after restore          | Denied (`42501` — `pgmigBlockedForRuntimeAfterRestore: true`)                      |
| All restored `app.*` tables owned by migrator role            | `true`                                                                             |
| All 6 RLS tables retain `ENABLE` + `FORCE ROW LEVEL SECURITY` | `true`                                                                             |
| Restored Alice joined row (resource/category/tag/note)        | Intact (`Alice Doc`, `Research`, `important`, `Alice confidential synthetic note`) |
| Cross-account Bob rows visible to Alice after restore         | `0`                                                                                |

## 2. Operational Limitations and Cloud Status

- Local drills prove schema/ACL/ownership/`FORCE RLS` fidelity using PostgreSQL `18.6` `pg_dump` / `pg_restore`.
- **Not verified:** Real Neon Free PITR (6-hour window), remote TLS `pg_dump` performance/bandwidth limits, and owner-controlled encrypted off-provider backup storage cadence.
- **Note:** Neon Free requires manual owner-triggered `pg_dump` backups for retention beyond the 6-hour PITR window (see `11-manual-owner-setup-guide.md` and `12-deployment-and-rollback-runbook.md`).
