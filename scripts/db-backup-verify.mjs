import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { getMigrationStatus, runMigrationsUp } from "../packages/database/dist/index.js";
import { loadScopedEnvFile } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import { validateAdminBootstrapTarget, verifyAdminClusterIdentity } from "./db-bootstrap-roles.mjs";

import {
  decryptBackupBuffer,
  encryptBackupBuffer,
  executeEncryptedBackup,
  executeEncryptedRestore,
} from "./db-prod-backup.mjs";

export { decryptBackupBuffer, encryptBackupBuffer };

const FORCED_RLS_TABLES = [
  "user_preferences",
  "resources",
  "categories",
  "tags",
  "resource_tags",
  "personal_notes",
  "background_jobs",
  "resource_extractions",
  "resource_enrichments",
  "ai_usage_ledger",
  "reminders",
  "email_unsubscribe_tokens",
  "notifications",
  "notification_deliveries",
  "email_delivery_quotas",
];

const EXPECTED_STAGE18_INDEXES = [
  "ix_res_ext_pending_auto_enrich",
  "ix_bg_jobs_active_type_user",
  "ix_verifications_value",
  "ix_sessions_created_at",
  "ix_notifications_user_resource",
  "ix_notifications_reminder",
  "ix_notif_deliveries_user_resource",
  "ix_resources_user_active_progress_created",
  "ix_email_unsub_tokens_revoked_at",
];

function quoteIdent(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

function buildDbUrl(baseUrl, dbName, credentials) {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  if (credentials) {
    parsed.username = credentials.user;
    parsed.password = credentials.password;
  }
  return parsed.toString();
}

function quoteLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function prepareScopedMigrationsCopy(sourceDir, targetDir, { appRole, workerRole, ownerRole }) {
  fs.mkdirSync(targetDir, { recursive: true });
  const files = fs.readdirSync(sourceDir).filter((f) => f.endsWith(".sql"));
  for (const file of files) {
    let sql = fs.readFileSync(path.join(sourceDir, file), "utf8");
    sql = sql.replaceAll("saved_resources_app", appRole);
    sql = sql.replaceAll("saved_resources_worker", workerRole);
    sql = sql.replaceAll("saved_resources_owner", ownerRole);
    fs.writeFileSync(path.join(targetDir, file), sql, "utf8");
  }
}

async function expectQueryDenied(client, sql, params, label) {
  try {
    await client.query(sql, params);
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : undefined;
    if (code === "42501" || code === "42P01") {
      return;
    }
    throw new Error(`Expected permission denial for "${label}", got unexpected error (${code}).`, {
      cause: err,
    });
  }
  throw new Error(`SECURITY FAILURE: "${label}" unexpectedly succeeded!`);
}

function sanitizeExecFailure(label, err) {
  const meta = toSafeErrorMeta(err);
  return `${label} failed (${meta.code ?? meta.name ?? "error"})`;
}

/**
 * Executes a complete isolated, FULL-ACL, 4-role, FORCE-RLS-verified backup -> encrypt ->
 * decrypt -> restore -> multi-user security verification drill against the verified
 * isolated local PostgreSQL cluster.
 *
 * Authorized backup identity note:
 * Because `FORCE ROW LEVEL SECURITY` enforces RLS even on table owners (`saved_resources_migrator`),
 * logical full-fidelity `pg_dump` of user-scoped tables MUST execute as the cluster's
 * authorized `BYPASSRLS` backup identity (e.g. `neondb_owner` in Neon or isolated `postgres`
 * locally) — NEVER by weakening RLS or granting runtime roles elevated privileges.
 *
 * Cleanup safety (Stage 17 pattern):
 * - Tracks every created database, role, and temp directory.
 * - Never drops pre-existing databases or roles.
 * - Never suppresses cleanup errors; preserves primary error and fails if cleanup fails.
 * - Bounds external `pg_dump`/`pg_restore` calls with explicit timeout and maxBuffer.
 */
export async function runBackupRestoreDrill({ env = process.env } = {}) {
  loadScopedEnvFile(".env.admin");
  const adminUrl = env.ADMIN_DATABASE_URL?.trim();
  if (!adminUrl) {
    throw new Error("ADMIN_DATABASE_URL is required for the isolated backup/restore drill.");
  }

  const target = validateAdminBootstrapTarget(adminUrl, env);
  const verifyOptions = {
    expectedPort: target.port,
    expectedRole: target.username || "postgres",
    expectedDataDir: path.join(process.cwd(), ".local", "pgdata"),
    allowCi: target.allowCi,
  };
  const sourceMigrationsDir = path.join(process.cwd(), "packages", "database", "migrations");
  const runId = crypto.randomBytes(5).toString("hex");
  const srcDb = `sr_backup_src_${runId}`;
  const dstDb = `sr_backup_dst_${runId}`;
  const migRole = `sr_bk_mig_${runId}`;
  const appRole = `sr_bk_app_${runId}`;
  const workerRole = `sr_bk_wrk_${runId}`;
  const ownerRole = `sr_bk_own_${runId}`;
  const rolePasswords = {
    mig: crypto.randomBytes(24).toString("base64url"),
    app: crypto.randomBytes(24).toString("base64url"),
    worker: crypto.randomBytes(24).toString("base64url"),
    owner: crypto.randomBytes(24).toString("base64url"),
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `sr-backup-${runId}-`));
  const scopedMigrationsDir = path.join(tmpDir, "migrations");
  const encPath = path.join(tmpDir, "synthetic-full-acl.dump.enc");
  const ephemeralPassphrase = crypto.randomBytes(32).toString("base64url");

  const createdDatabases = [];
  const createdRoles = [];
  const cleanupFailures = [];
  let primaryError = null;
  let report = null;

  const adminClient = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 8000 });
  await adminClient.connect();

  try {
    await verifyAdminClusterIdentity(adminClient, {
      ...verifyOptions,
      expectedDatabase: "postgres",
    });

    // Collision guards: never drop or reuse pre-existing databases or roles.
    for (const dbName of [srcDb, dstDb]) {
      const exists = await adminClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [
        dbName,
      ]);
      if (exists.rowCount && exists.rowCount > 0) {
        throw new Error(`Refusing backup drill: generated database "${dbName}" already exists.`);
      }
    }
    for (const roleName of [migRole, appRole, workerRole, ownerRole]) {
      const exists = await adminClient.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [
        roleName,
      ]);
      if (exists.rowCount && exists.rowCount > 0) {
        throw new Error(`Refusing backup drill: generated role "${roleName}" already exists.`);
      }
    }

    // Create 4 fresh least-privilege restricted roles matching production attributes.
    const roleSpecs = [
      { name: migRole, pw: rolePasswords.mig },
      { name: appRole, pw: rolePasswords.app },
      { name: workerRole, pw: rolePasswords.worker },
      { name: ownerRole, pw: rolePasswords.owner },
    ];
    for (const r of roleSpecs) {
      await adminClient.query(
        `CREATE ROLE ${quoteIdent(r.name)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION PASSWORD ${quoteLiteral(r.pw)}`,
      );
      createdRoles.push(r.name);
    }

    // Create source and destination databases with restricted PUBLIC connectivity.
    for (const dbName of [srcDb, dstDb]) {
      await adminClient.query(`CREATE DATABASE ${quoteIdent(dbName)}`);
      createdDatabases.push(dbName);
      await adminClient.query(`REVOKE ALL ON DATABASE ${quoteIdent(dbName)} FROM PUBLIC`);
      await adminClient.query(
        `GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${quoteIdent(dbName)} TO ${quoteIdent(migRole)}`,
      );
      await adminClient.query(
        `GRANT CONNECT ON DATABASE ${quoteIdent(dbName)} TO ${quoteIdent(appRole)}, ${quoteIdent(workerRole)}, ${quoteIdent(ownerRole)}`,
      );
    }

    // Prepare schema `app` owned by migRole in source DB & revoke public schema privileges.
    const srcAdminClient = new pg.Client({
      connectionString: buildDbUrl(adminUrl, srcDb),
      connectionTimeoutMillis: 8000,
    });
    await srcAdminClient.connect();
    try {
      await verifyAdminClusterIdentity(srcAdminClient, {
        ...verifyOptions,
        expectedDatabase: srcDb,
      });
      await srcAdminClient.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await srcAdminClient.query(
        `CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ${quoteIdent(migRole)}`,
      );
      await srcAdminClient.query("REVOKE ALL ON SCHEMA app FROM PUBLIC");
      await srcAdminClient.query(`GRANT USAGE, CREATE ON SCHEMA app TO ${quoteIdent(migRole)}`);
      await srcAdminClient.query(
        `GRANT USAGE ON SCHEMA app TO ${quoteIdent(appRole)}, ${quoteIdent(workerRole)}, ${quoteIdent(ownerRole)}`,
      );
    } finally {
      await srcAdminClient.end();
    }

    // Prepare clean destination DB schema permissions before restore.
    const dstPrepClient = new pg.Client({
      connectionString: buildDbUrl(adminUrl, dstDb),
      connectionTimeoutMillis: 8000,
    });
    await dstPrepClient.connect();
    try {
      await verifyAdminClusterIdentity(dstPrepClient, {
        ...verifyOptions,
        expectedDatabase: dstDb,
      });
      await dstPrepClient.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
    } finally {
      await dstPrepClient.end();
    }

    // 1. Apply migrations 0001–0019 as restricted `migRole` using exact-parity role-scoped SQL copy.
    prepareScopedMigrationsCopy(sourceMigrationsDir, scopedMigrationsDir, {
      appRole,
      workerRole,
      ownerRole,
    });
    const srcMigClient = new pg.Client({
      connectionString: buildDbUrl(adminUrl, srcDb, { user: migRole, password: rolePasswords.mig }),
      connectionTimeoutMillis: 8000,
    });
    let appliedCount = 0;
    await srcMigClient.connect();
    try {
      const applied = await runMigrationsUp({
        dbClient: srcMigClient,
        migrationsDir: scopedMigrationsDir,
      });
      appliedCount = applied.length;
      // Apply the exact post-migration owner grant required on custom-named DBs (e.g. Neon `neondb`).
      await srcMigClient.query(`REVOKE ALL ON TABLE app.users FROM ${quoteIdent(ownerRole)}`);
      await srcMigClient.query(`GRANT USAGE ON SCHEMA app TO ${quoteIdent(ownerRole)}`);
      await srcMigClient.query(
        `GRANT SELECT (id, email, email_verified, created_at) ON TABLE app.users TO ${quoteIdent(ownerRole)}`,
      );
      // Lock down default PUBLIC privileges explicitly.
      await srcMigClient.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdent(migRole)} IN SCHEMA app REVOKE ALL ON TABLES FROM PUBLIC`,
      );
      await srcMigClient.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdent(migRole)} IN SCHEMA app REVOKE ALL ON FUNCTIONS FROM PUBLIC`,
      );
    } finally {
      await srcMigClient.end();
    }

    // Seed TWO distinct synthetic accounts (Alice & Bob) via appRole with RLS enforced!
    const aliceResId = crypto.randomUUID();
    const bobResId = crypto.randomUUID();
    const aliceCatId = crypto.randomUUID();
    const srcAppSeedClient = new pg.Client({
      connectionString: buildDbUrl(adminUrl, srcDb, { user: appRole, password: rolePasswords.app }),
      connectionTimeoutMillis: 8000,
    });
    await srcAppSeedClient.connect();
    try {
      await srcAppSeedClient.query("BEGIN");
      await srcAppSeedClient.query(
        `INSERT INTO app.users (id, name, email, email_verified, created_at, updated_at)
         VALUES ('drill-alice', 'Alice Drill', 'alice@example.invalid', true, now(), now()),
                ('drill-bob', 'Bob Drill', 'bob@example.invalid', false, now(), now())`,
      );
      await srcAppSeedClient.query("SELECT set_config('app.current_user_id', 'drill-alice', true)");
      await srcAppSeedClient.query(
        `INSERT INTO app.categories (id, user_id, name, normalised_name)
         VALUES ($1, 'drill-alice', 'Alice Docs', 'alice docs')`,
        [aliceCatId],
      );
      await srcAppSeedClient.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, category_id)
         VALUES ($1, 'drill-alice', 'https://alice.example.invalid/doc', 'https://alice.example.invalid/doc', 'Alice Private Doc', $2)`,
        [aliceResId, aliceCatId],
      );
      await srcAppSeedClient.query(
        `INSERT INTO app.personal_notes (user_id, resource_id, body)
         VALUES ('drill-alice', $1, 'Alice secret note')`,
        [aliceResId],
      );
      await srcAppSeedClient.query(
        `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone, status, created_at, updated_at)
         VALUES (gen_random_uuid(), 'drill-alice', $1, now() + interval '1 day', 'UTC', 'scheduled', now(), now())`,
        [aliceResId],
      );

      await srcAppSeedClient.query("SELECT set_config('app.current_user_id', 'drill-bob', true)");
      await srcAppSeedClient.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title)
         VALUES ($1, 'drill-bob', 'https://bob.example.invalid/link', 'https://bob.example.invalid/link', 'Bob Private Link')`,
        [bobResId],
      );
      await srcAppSeedClient.query(
        `INSERT INTO app.personal_notes (user_id, resource_id, body)
         VALUES ('drill-bob', $1, 'Bob secret note')`,
        [bobResId],
      );
      await srcAppSeedClient.query("COMMIT");
    } catch (err) {
      await srcAppSeedClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      await srcAppSeedClient.end();
    }

    // 2. FULL-FIDELITY encrypted backup via the exact guarded production CLI module (`db-prod-backup.mjs`).
    const backupRes = await executeEncryptedBackup({
      databaseUrl: buildDbUrl(adminUrl, srcDb),
      outputEncPath: encPath,
      passphrase: ephemeralPassphrase,
      allowLocalDrill: true,
    });
    const plainBytes = { length: backupRes.plainDumpBytes };
    const encBytes = fs.readFileSync(encPath);

    let wrongKeyRejected = false;
    try {
      decryptBackupBuffer(encBytes, "wrong-passphrase-1234567890");
    } catch {
      wrongKeyRejected = true;
    }
    if (!wrongKeyRejected) {
      throw new Error("Encrypted backup accepted an invalid passphrase!");
    }

    let tamperRejected = false;
    const tampered = Buffer.from(encBytes);
    tampered[tampered.length - 1] ^= 0x01;
    try {
      decryptBackupBuffer(tampered, ephemeralPassphrase);
    } catch {
      tamperRejected = true;
    }
    if (!tamperRejected) {
      throw new Error("Encrypted backup accepted tampered ciphertext!");
    }

    // 3. Refuse restore into a database that already contains schema `app` (srcDb).
    let overwriteRefused = false;
    try {
      await executeEncryptedRestore({
        databaseUrl: buildDbUrl(adminUrl, srcDb),
        inputEncPath: encPath,
        passphrase: ephemeralPassphrase,
        allowLocalDrill: true,
      });
    } catch (err) {
      overwriteRefused = String(err?.message ?? "").includes('already contains schema "app"');
    }
    if (!overwriteRefused) {
      throw new Error("Guarded restore failed to refuse overwriting an existing database!");
    }

    // 4. FULL-FIDELITY restore into clean empty dstDb (schema `app` intentionally absent).
    await executeEncryptedRestore({
      databaseUrl: buildDbUrl(adminUrl, dstDb),
      inputEncPath: encPath,
      passphrase: ephemeralPassphrase,
      allowLocalDrill: true,
    });

    // 5a. Administrative catalog verification on restored destination DB.
    const dstAdmin = new pg.Client({
      connectionString: buildDbUrl(adminUrl, dstDb),
      connectionTimeoutMillis: 8000,
    });
    let restoredStatus;
    let stageVersion;
    let forcedRlsCount = 0;
    let stage18IndexesFound = 0;
    let wrongOwners = 0;
    let publicSecDefExecute = 0;
    await dstAdmin.connect();
    try {
      await verifyAdminClusterIdentity(dstAdmin, {
        ...verifyOptions,
        expectedDatabase: dstDb,
      });
      restoredStatus = await getMigrationStatus({
        dbClient: dstAdmin,
        migrationsDir: scopedMigrationsDir,
      });
      if (
        appliedCount !== 19 ||
        restoredStatus.pending.length !== 0 ||
        restoredStatus.applied.length !== appliedCount
      ) {
        throw new Error(
          `Restored migration history mismatch (applied=${restoredStatus.applied.length}, source=${appliedCount}, pending=${restoredStatus.pending.length}).`,
        );
      }
      stageVersion = (
        await dstAdmin.query("SELECT stage_version FROM app.foundation_metadata WHERE id = 1")
      ).rows[0]?.stage_version;
      if (stageVersion !== "stage-12") {
        throw new Error(`Unexpected stage_version after restore: ${stageVersion}`);
      }

      // Role attributes & zero privileged memberships.
      const rolesRes = await dstAdmin.query(
        `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit, rolreplication
         FROM pg_roles WHERE rolname = ANY($1::text[])`,
        [[migRole, appRole, workerRole, ownerRole]],
      );
      if (rolesRes.rowCount !== 4) throw new Error("Missing restored restricted roles.");
      for (const row of rolesRes.rows) {
        if (
          row.rolsuper ||
          row.rolcreatedb ||
          row.rolcreaterole ||
          row.rolbypassrls ||
          row.rolinherit ||
          row.rolreplication
        ) {
          throw new Error(`Role "${row.rolname}" has unexpected elevated attributes.`);
        }
      }

      // Schema, table, and function ownership must belong strictly to migRole.
      const schemaOwner = (
        await dstAdmin.query(
          "SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'app'",
        )
      ).rows[0]?.owner;
      if (schemaOwner !== migRole) {
        throw new Error(`Schema app owner mismatch after restore: ${schemaOwner}`);
      }
      const badTblOwners = await dstAdmin.query(
        "SELECT count(*)::int AS cnt FROM pg_tables WHERE schemaname = 'app' AND tableowner <> $1",
        [migRole],
      );
      const badFnOwners = await dstAdmin.query(
        `SELECT count(*)::int AS cnt
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app' AND pg_get_userbyid(p.proowner) <> $1`,
        [migRole],
      );
      wrongOwners = (badTblOwners.rows[0]?.cnt ?? 0) + (badFnOwners.rows[0]?.cnt ?? 0);
      if (wrongOwners > 0) {
        throw new Error(`Found ${wrongOwners} objects not owned by ${migRole} after restore.`);
      }

      // FORCE RLS on all 15 user/protected tables.
      const rlsRes = await dstAdmin.query(
        `SELECT count(*)::int AS cnt
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'app' AND c.relforcerowsecurity = true AND c.relname = ANY($1::text[])`,
        [FORCED_RLS_TABLES],
      );
      forcedRlsCount = rlsRes.rows[0]?.cnt ?? 0;
      if (forcedRlsCount !== FORCED_RLS_TABLES.length) {
        throw new Error(
          `Expected ${FORCED_RLS_TABLES.length} FORCE RLS tables, got ${forcedRlsCount}.`,
        );
      }

      // SECURITY DEFINER functions must revoke PUBLIC EXECUTE.
      const pubExec = await dstAdmin.query(
        `SELECT count(*)::int AS cnt
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app' AND p.prosecdef = true AND has_function_privilege('public', p.oid, 'EXECUTE')`,
      );
      publicSecDefExecute = pubExec.rows[0]?.cnt ?? 0;
      if (publicSecDefExecute > 0) {
        throw new Error(
          `Found ${publicSecDefExecute} SECURITY DEFINER functions executable by PUBLIC.`,
        );
      }

      // Migration 0019: verify app.get_reminder_email_context exists and grants EXECUTE strictly to workerRole.
      const ctxFnSig = "app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)";
      const ctxPrivRes = await dstAdmin.query(
        `SELECT
           to_regprocedure($1) IS NOT NULL AS fn_exists,
           has_function_privilege('public', $1, 'EXECUTE') AS pub_exec,
           has_function_privilege($2, $1, 'EXECUTE') AS worker_exec,
           has_function_privilege($3, $1, 'EXECUTE') AS app_exec,
           has_function_privilege($4, $1, 'EXECUTE') AS owner_exec`,
        [ctxFnSig, workerRole, appRole, ownerRole],
      );
      const cp = ctxPrivRes.rows[0];
      if (
        !cp?.fn_exists ||
        cp.pub_exec !== false ||
        cp.worker_exec !== true ||
        cp.app_exec !== false ||
        cp.owner_exec !== false
      ) {
        throw new Error(
          `Unexpected app.get_reminder_email_context privileges after restore: ${JSON.stringify(cp)}`,
        );
      }

      // Stage 18 performance indexes.
      const idxRes = await dstAdmin.query(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'app' AND indexname = ANY($1::text[])",
        [EXPECTED_STAGE18_INDEXES],
      );
      stage18IndexesFound = idxRes.rowCount ?? 0;
      if (stage18IndexesFound !== EXPECTED_STAGE18_INDEXES.length) {
        throw new Error(`Missing Stage 18 indexes after restore (${stage18IndexesFound}/9).`);
      }
    } finally {
      await dstAdmin.end();
    }

    // 5b. Real restricted `appRole` cross-user isolation verification after restore.
    const dstApp = new pg.Client({
      connectionString: buildDbUrl(adminUrl, dstDb, { user: appRole, password: rolePasswords.app }),
      connectionTimeoutMillis: 8000,
    });
    let aliceVisible = 0;
    let bobVisible = 0;
    let unsetVisible = 0;
    await dstApp.connect();
    try {
      await expectQueryDenied(
        dstApp,
        "SELECT * FROM app.pgmigrations",
        [],
        "app read pgmigrations",
      );
      await expectQueryDenied(
        dstApp,
        "SELECT * FROM app.get_reminder_email_context(NULL, NULL, '', NULL, NULL, '')",
        [],
        "app execute get_reminder_email_context",
      );
      await expectQueryDenied(dstApp, "CREATE TABLE app.should_fail (id int)", [], "app DDL");

      await dstApp.query("BEGIN");
      unsetVisible = (await dstApp.query("SELECT count(*)::int AS cnt FROM app.resources")).rows[0]
        .cnt;
      await dstApp.query("SELECT set_config('app.current_user_id', 'drill-alice', true)");
      const aliceRows = await dstApp.query("SELECT user_title FROM app.resources");
      aliceVisible = aliceRows.rowCount ?? 0;
      if (aliceVisible !== 1 || aliceRows.rows[0]?.user_title !== "Alice Private Doc") {
        throw new Error("Restored RLS isolation failed for Alice.");
      }
      await dstApp.query("SELECT set_config('app.current_user_id', 'drill-bob', true)");
      const bobRows = await dstApp.query("SELECT user_title FROM app.resources");
      bobVisible = bobRows.rowCount ?? 0;
      if (bobVisible !== 1 || bobRows.rows[0]?.user_title !== "Bob Private Link") {
        throw new Error("Restored RLS isolation failed for Bob.");
      }
      await dstApp.query("COMMIT");
      if (unsetVisible !== 0) {
        throw new Error("Restored RLS leaked rows when app.current_user_id was unset.");
      }
    } finally {
      await dstApp.end();
    }

    // 5c. Real restricted `workerRole` verification after restore.
    const dstWorker = new pg.Client({
      connectionString: buildDbUrl(adminUrl, dstDb, {
        user: workerRole,
        password: rolePasswords.worker,
      }),
      connectionTimeoutMillis: 8000,
    });
    await dstWorker.connect();
    try {
      await dstWorker.query("SELECT count(*)::int AS cnt FROM app.background_jobs");
      const ctxWorkerRes = await dstWorker.query(
        "SELECT * FROM app.get_reminder_email_context(NULL, NULL, '', NULL, NULL, '')",
      );
      if ((ctxWorkerRes.rowCount ?? 0) !== 0) {
        throw new Error("Expected empty result for NULL-fenced get_reminder_email_context call.");
      }
      await expectQueryDenied(
        dstWorker,
        "SELECT * FROM app.pgmigrations",
        [],
        "worker read pgmigrations",
      );
      await expectQueryDenied(
        dstWorker,
        "SELECT * FROM app.personal_notes",
        [],
        "worker read personal_notes",
      );
      await expectQueryDenied(
        dstWorker,
        "SELECT * FROM app.resources",
        [],
        "worker read resources",
      );
      await expectQueryDenied(dstWorker, "CREATE TABLE app.worker_fail (id int)", [], "worker DDL");
    } finally {
      await dstWorker.end();
    }

    // 5d. Real restricted `ownerRole` verification after restore.
    const dstOwner = new pg.Client({
      connectionString: buildDbUrl(adminUrl, dstDb, {
        user: ownerRole,
        password: rolePasswords.owner,
      }),
      connectionTimeoutMillis: 8000,
    });
    let ownerVisibleUsers = 0;
    await dstOwner.connect();
    try {
      const ownerUsers = await dstOwner.query(
        "SELECT id, email, email_verified, created_at FROM app.users ORDER BY email",
      );
      ownerVisibleUsers = ownerUsers.rowCount ?? 0;
      if (ownerVisibleUsers !== 2) {
        throw new Error(`Expected owner role to see 2 synthetic users, got ${ownerVisibleUsers}.`);
      }
      await expectQueryDenied(dstOwner, "SELECT name FROM app.users", [], "owner read users.name");
      await expectQueryDenied(dstOwner, "SELECT * FROM app.resources", [], "owner read resources");
      await expectQueryDenied(
        dstOwner,
        "SELECT * FROM app.personal_notes",
        [],
        "owner read personal_notes",
      );
      await expectQueryDenied(
        dstOwner,
        "SELECT * FROM app.get_reminder_email_context(NULL, NULL, '', NULL, NULL, '')",
        [],
        "owner execute get_reminder_email_context",
      );
      await expectQueryDenied(dstOwner, "DELETE FROM app.users", [], "owner delete users");
    } finally {
      await dstOwner.end();
    }

    report = {
      ok: true,
      backupIdentityModel: "authorized_bypassrls_owner_full_acl",
      appliedMigrations: appliedCount,
      restoredMigrationsApplied: restoredStatus.applied.length,
      restoredPending: restoredStatus.pending.length,
      stageVersion,
      plainDumpBytes: plainBytes.length,
      encryptedDumpBytes: encBytes.length,
      wrongKeyRejected,
      tamperRejected,
      overwriteRefused,
      forcedRlsTables: forcedRlsCount,
      stage18IndexesFound,
      wrongOwners,
      publicSecurityDefinerExecuteCount: publicSecDefExecute,
      postRestoreIsolation: {
        unsetVisible,
        aliceVisible,
        bobVisible,
        ownerVisibleUsers,
        appDeniedPgMigrationsAndDdl: true,
        workerVerifiedAndDeniedDdl: true,
        ownerDeniedPrivateTablesAndColumns: true,
      },
    };
  } catch (err) {
    primaryError = err;
  } finally {
    for (const dbName of createdDatabases.reverse()) {
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)} WITH (FORCE)`);
      } catch (err) {
        cleanupFailures.push(`drop_db(${dbName}): ${sanitizeExecFailure("cleanup", err)}`);
      }
    }
    for (const roleName of createdRoles.reverse()) {
      try {
        await adminClient.query(`DROP ROLE IF EXISTS ${quoteIdent(roleName)}`);
      } catch (err) {
        cleanupFailures.push(`drop_role(${roleName}): ${sanitizeExecFailure("cleanup", err)}`);
      }
    }
    try {
      await adminClient.end();
    } catch (err) {
      cleanupFailures.push(`close_admin: ${sanitizeExecFailure("cleanup", err)}`);
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (err) {
      cleanupFailures.push(`rm_tmp: ${sanitizeExecFailure("cleanup", err)}`);
    }
  }

  if (primaryError) {
    if (cleanupFailures.length > 0) {
      const msg = `${primaryError instanceof Error ? primaryError.message : String(primaryError)} | cleanup_failures=[${cleanupFailures.join("; ")}]`;
      throw new Error(msg);
    }
    throw primaryError;
  }
  if (cleanupFailures.length > 0) {
    throw new Error(
      `Backup drill verification passed, but cleanup failed: ${cleanupFailures.join("; ")}`,
    );
  }
  return report;
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runBackupRestoreDrill()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(`[db-backup-verify] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
}
