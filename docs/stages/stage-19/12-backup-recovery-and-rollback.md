# Stage 19 — Backup, Recovery and Rollback Runbook

## 1. Authorized Backup Identity for `FORCE ROW LEVEL SECURITY`

SaveDue enables `FORCE ROW LEVEL SECURITY` on all 15 user-scoped/protected tables so even the table owner (`saved_resources_migrator`) cannot bypass RLS unintentionally.

- Full-fidelity logical backups (`pg_dump --format=custom`, preserving schema/table/function ownership, ACLs, policies, and `SECURITY DEFINER` grants) **MUST** run as the cluster's authorized `BYPASSRLS` backup identity (`neondb_owner` in Neon; isolated `postgres` locally) — **never** by weakening RLS or elevating `saved_resources_app`, `saved_resources_worker`, or `saved_resources_owner`.
- **Never** store real database dumps or backups inside Git, review archives, or Render's ephemeral filesystem.

## 2. Unambiguous Fresh Install vs. Full-ACL Restore Preparation (`FIX-S19R2-05`)

| Scenario                               | SQL Script                                                                       | Schema `app` Before Next Step                     | Next Step                                                                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Fresh empty install** (migrations)   | `docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql` | **Created** (owned by `saved_resources_migrator`) | `npm run db:migrate:prod -- up --confirm-production` → `01b-post-migration-owner-grants.sql` → `02-verify-privileges-and-rls.sql`          |
| **Full-ACL backup restore** (recovery) | `docs/deployment/private-beta/remediation/sql/01-prepare-restore-roles.sql`      | **INTENTIONALLY ABSENT**                          | `node scripts/db-prod-backup.mjs restore --in=/off-repo/backup.dump.enc --confirm-production-restore` → `02-verify-privileges-and-rls.sql` |

## 3. Guarded Encrypted Backup & Restore CLI (`scripts/db-prod-backup.mjs`)

- Format: `SDBK01\0` (7B) | `salt` (16B) | `iv` (12B) | `authTag` (16B) | `ciphertext` (`scrypt` `N=16384,r=8,p=1` + `AES-256-GCM` w/ AAD).
- Requires explicit `--confirm-production-backup` / `--confirm-production-restore` flags (or `--allow-local-drill` strictly locked to isolated loopback port `55432`).
- Requires `sslmode=verify-full` and rejects loopback hosts in production mode.
- Reads passphrase strictly from `BACKUP_PASSPHRASE` env var (`>= 16` chars, never CLI args).
- Refuses output paths inside the repository working tree, refuses overwriting existing `.enc` files, and **refuses restoring into any database that already contains schema `app`**.
- Cleans up temporary plaintext dump files in `finally` even on failure; bounds `pg_dump`/`pg_restore` (`timeout: 60s`).
- Supports explicit `--ssl-root-cert=PATH` or validated `PGSSLROOTCERT` PEM bundles consistently across `pg.Client` (`ssl.ca`) and `pg_dump`/`pg_restore` (keeping `sslmode=verify-full` and stripping all other `PG*` vars), with safe diagnostic error classification (`certificate_missing`, `certificate_invalid`, `authentication_failed`, `missing_executable`, `timeout`, `connection_failed`, `permission_denied`). See [21-production-reliability-and-immediate-processing.md](21-production-reliability-and-immediate-processing.md).

```bash
# Encrypted backup (store .enc outside Git and Render!)
BACKUP_PASSPHRASE="<from-password-manager>" \
DATABASE_BACKUP_URL="postgresql://neondb_owner:<pw>@<direct-neon-host>/neondb?sslmode=verify-full" \
  node scripts/db-prod-backup.mjs backup --out=/secure/off-repo/savedue-$(date -u +%F).dump.enc --confirm-production-backup

# Full-ACL restore into a BRAND-NEW empty DB prepared with 01-prepare-restore-roles.sql
BACKUP_PASSPHRASE="<from-password-manager>" \
DATABASE_BACKUP_URL="postgresql://neondb_owner:<pw>@<direct-neon-host>/<new-db>?sslmode=verify-full" \
  node scripts/db-prod-backup.mjs restore --in=/secure/off-repo/savedue-YYYY-MM-DD.dump.enc --confirm-production-restore
```

## 4. Automated Local Verification Drill (`scripts/db-backup-verify.mjs`)

Exercises `executeEncryptedBackup()` and `executeEncryptedRestore()` directly against 2 disposable databases + 4 fresh restricted roles + 2 synthetic accounts (**Alice & Bob**), verifying wrong-key rejection, single-bit tamper rejection, overwrite-refusal guard, full ownership/ACL/`FORCE RLS`/`SECURITY DEFINER` restoration, real restricted `app`/`worker`/`owner` queries, and strict Stage 17-grade cleanup.

## 5. Application & Forward-Only Production Migration Rollback

- **Application rollback:** Redeploy the previous approved commit SHA manually in Render Dashboard (`autoDeploy: false`).
- **Database migrations are strictly forward-only in production:** Never run `db:migrate:prod -- down`. Use additive forward-fix migrations or restore from the latest verified encrypted backup into a brand-new database.
