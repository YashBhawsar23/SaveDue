# Stage 20 — Backup, Recovery and Rollback Verification

## Fresh Synthetic Local Backup & Restore Drill (2026-12-30)

Executed `node scripts/db-backup-verify.mjs` directly against isolated local PostgreSQL 18.6 (`127.0.0.1:55432`) with disposable databases and 4 restricted roles:

```json
{
  "ok": true,
  "backupIdentityModel": "authorized_bypassrls_owner_full_acl",
  "appliedMigrations": 19,
  "restoredMigrationsApplied": 19,
  "restoredPending": 0,
  "plainDumpBytes": 240532,
  "encryptedDumpBytes": 240583,
  "wrongKeyRejected": true,
  "tamperRejected": true,
  "overwriteRefused": true,
  "forcedRlsTables": 15,
  "stage18IndexesFound": 9,
  "wrongOwners": 0,
  "publicSecurityDefinerExecuteCount": 0,
  "postRestoreIsolation": {
    "unsetVisible": 0,
    "aliceVisible": 1,
    "bobVisible": 1,
    "ownerVisibleUsers": 2,
    "appDeniedPgMigrationsAndDdl": true,
    "workerVerifiedAndDeniedDdl": true,
    "ownerDeniedPrivateTablesAndColumns": true
  }
}
```

## Production Backup Restore Status

- **Local synthetic drill:** **PASS** (verified `2026-12-30` above).
- **Real production off-provider backup & isolated restore drill:** **`NOT VERIFIED`** in this session (agent has no production DB credentials or off-repo backup file access). Owner must run the guarded procedure documented in `docs/stages/stage-19/12-backup-recovery-and-rollback.md` using `scripts/db-prod-backup.mjs` and `01-prepare-restore-roles.sql` into a separate empty disposable database — **never** into active production.

## Application, Migration & PWA Rollback Procedures

- **Application rollback:** Manually redeploy the previous approved commit SHA in Render Dashboard (`autoDeploy: false`).
- **Database migrations:** Strictly **forward-only** in production (`db-migrate-prod.mjs` blocks `down`). Recover via additive forward-fix migration or full-ACL restore into a new database.
- **PWA service worker retirement:** Deploy the self-unregistering kill-switch worker at `/sw.js` with `Cache-Control: no-cache` and `Service-Worker-Allowed: /`, and remove `registerServiceWorker()` from `main.tsx` (per `docs/stages/stage-19-1-pwa/07-deployment-update-and-rollback-runbook.md`). Never rely on simply deleting `/sw.js`.
