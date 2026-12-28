import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { findWorkspaceRoot, loadScopedEnvFile } from "../packages/shared/dist/env.js";
import { toSafeErrorMeta } from "../packages/shared/dist/logging.js";
import { redactDatabaseUrl } from "../packages/database/dist/config.js";
import {
  getMigrationStatus,
  runMigrationsDown,
  runMigrationsUp,
} from "../packages/database/dist/migrations.js";
import { validateAdminBootstrapTarget, verifyAdminClusterIdentity } from "./db-bootstrap-roles.mjs";

function requireEnv(name, env = process.env) {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function dbUrlFor(adminUrl, dbName) {
  const u = new URL(adminUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createPrefixMigDir(fullMigDir, maxVersion) {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `sr-migchk-${maxVersion}-${randomUUID().slice(0, 8)}-`),
  );
  for (const file of fs.readdirSync(fullMigDir).sort()) {
    const match = /^(\d{4})_/.exec(file);
    if (match && file.endsWith(".sql") && Number(match[1]) <= maxVersion) {
      fs.copyFileSync(path.join(fullMigDir, file), path.join(dir, file));
    }
  }
  return dir;
}

/**
 * Validates `ADMIN_DATABASE_URL` strictly for disposable migration-history verification.
 * Reuses `validateAdminBootstrapTarget` and additionally requires an explicit non-5432
 * port and explicit `LOCAL_PG_PORT` when not running under explicitly authorised CI flags.
 */
export function validateMigrationVerificationTarget(adminUrl, env = process.env) {
  const target = validateAdminBootstrapTarget(adminUrl, env);
  const parsed = new URL(adminUrl);

  if (!target.allowCi) {
    const configuredLocalPort = env.LOCAL_PG_PORT?.trim();
    if (!configuredLocalPort) {
      throw new Error(
        "Refusing migration verification: LOCAL_PG_PORT must be explicitly configured for isolated local PostgreSQL verification.",
      );
    }
    if (!parsed.port) {
      throw new Error(
        "Refusing migration verification: ADMIN_DATABASE_URL must specify an explicit non-5432 port.",
      );
    }
    if (target.port === 5432 || Number(parsed.port) === 5432) {
      throw new Error(
        "Refusing migration verification: port 5432 is not permitted for isolated local migration verification.",
      );
    }
  }

  return target;
}

/**
 * Runs genuine fresh `0001`–`0019` and historical `0001`–`0014` -> `0014..0006` down/up
 * -> seeded exhausted email quota -> `0015`–`0019` upgrade & reservation-denial checks
 * strictly inside uniquely named disposable databases created by this execution.
 *
 * Safety guarantees:
 * - Reuses `validateAdminBootstrapTarget` and `verifyAdminClusterIdentity` before any DDL.
 * - Passes the exact verified `dbClient` to every `runMigrationsUp`, `runMigrationsDown`,
 *   and `getMigrationStatus` call (never opens unverified `databaseUrl` migration connections).
 * - Never drops a database that existed prior to this execution.
 * - Tracks and attempts cleanup of EVERY database created by this execution without
 *   silently suppressing cleanup failures.
 * - Preserves the original verification error if both verification and cleanup fail, and
 *   reports sanitised cleanup errors without exposing credentials or connection strings.
 */
export async function runMigrationHistoryVerification({
  env = process.env,
  expectedDataDir = path.join(findWorkspaceRoot(), ".local", "pgdata"),
  migrationsDir = path.join(findWorkspaceRoot(), "packages/database/migrations"),
  createClient = (connectionString) =>
    new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 45000,
    }),
  realpathFn = fs.realpathSync,
  platform = process.platform,
  runMigrationsUpFn = runMigrationsUp,
  runMigrationsDownFn = runMigrationsDown,
  getMigrationStatusFn = getMigrationStatus,
  logger = console.log,
  errorLogger = console.error,
} = {}) {
  const adminUrl = requireEnv("ADMIN_DATABASE_URL", env);
  const target = validateMigrationVerificationTarget(adminUrl, env);

  const verifyOptions = {
    expectedPort: target.port,
    expectedRole: target.username || "postgres",
    expectedDataDir,
    allowCi: target.allowCi,
    realpathFn,
    platform,
  };

  const runToken = randomUUID().replaceAll("-", "").slice(0, 12);
  const freshDb = `saved_resources_migchk_fresh_${runToken}`;
  const historyDb = `saved_resources_migchk_hist_${runToken}`;
  const createdDatabases = [];
  const cleanedDatabases = [];
  const cleanupFailures = [];
  let migDir14;
  let freshClient;
  let historyClient;
  let primaryError = null;
  let verificationResult = null;

  const safeEndClient = async (client, label) => {
    if (!client) return;
    try {
      await client.end();
    } catch (err) {
      cleanupFailures.push({ target: label, meta: toSafeErrorMeta(err) });
    }
  };

  logger(
    `[verify-migrations] Targeting ${redactDatabaseUrl(adminUrl)} (port ${target.port}, run ${runToken})`,
  );

  const adminClient = createClient(adminUrl);
  await adminClient.connect();

  try {
    // Verify connected cluster identity BEFORE creating or touching any database.
    await verifyAdminClusterIdentity(adminClient, {
      ...verifyOptions,
      expectedDatabase: "postgres",
    });

    // Create unique disposable databases without ever dropping pre-existing databases.
    for (const db of [freshDb, historyDb]) {
      const exists = await adminClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
      if (exists.rowCount && exists.rowCount > 0) {
        throw new Error(
          `Refusing migration verification: generated database "${db}" already exists.`,
        );
      }
      await adminClient.query(`CREATE DATABASE "${db}" ENCODING 'UTF8' TEMPLATE template0`);
      createdDatabases.push(db);
    }

    migDir14 = createPrefixMigDir(migrationsDir, 14);

    // 1) Fresh disposable DB: verify ONCE, reuse exact verified dbClient for every operation.
    const freshUrl = dbUrlFor(adminUrl, freshDb);
    freshClient = createClient(freshUrl);
    await freshClient.connect();
    await verifyAdminClusterIdentity(freshClient, {
      ...verifyOptions,
      expectedDatabase: freshDb,
    });

    await runMigrationsUpFn({ dbClient: freshClient, migrationsDir });
    const freshStatus = await getMigrationStatusFn({ dbClient: freshClient, migrationsDir });
    if (freshStatus.applied.length !== 19 || freshStatus.pending.length !== 0) {
      throw new Error(`Unexpected fresh migration status: ${JSON.stringify(freshStatus)}`);
    }
    logger("[verify-migrations] Fresh 0001-0019 applied: 19, pending: 0");

    const ctxFnSig = "app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)";
    const ctxPresentFresh = await freshClient.query("SELECT to_regprocedure($1) AS fn_oid", [
      ctxFnSig,
    ]);
    if (!ctxPresentFresh.rows[0]?.fn_oid) {
      throw new Error("Expected migration 0019 function app.get_reminder_email_context to exist.");
    }

    // Migrations 0019, 0018, and 0017 are cleanly reversible (down -> 16 -> up -> 19).
    await runMigrationsDownFn({ dbClient: freshClient, migrationsDir }, 3);
    const after0017Down = await getMigrationStatusFn({ dbClient: freshClient, migrationsDir });
    if (after0017Down.applied.length !== 16 || after0017Down.pending.length !== 3) {
      throw new Error(
        `Unexpected status after 0019+0018+0017 down: ${JSON.stringify(after0017Down)}`,
      );
    }
    const ctxRemovedDown = await freshClient.query("SELECT to_regprocedure($1) AS fn_oid", [
      ctxFnSig,
    ]);
    if (ctxRemovedDown.rows[0]?.fn_oid) {
      throw new Error("Expected app.get_reminder_email_context to be removed after 0019 rollback.");
    }
    logger("[verify-migrations] Fresh 0019+0018+0017 reversible rollback to 0016: PASS");

    let freshRefused = false;
    try {
      await runMigrationsDownFn({ dbClient: freshClient, migrationsDir }, 1);
    } catch (err) {
      freshRefused = /forward-only/i.test(String(err));
    }
    if (!freshRefused) {
      throw new Error("Expected migration 0016 down migration to refuse automatic rollback.");
    }
    logger("[verify-migrations] Fresh 0016 forward-only rollback refusal: PASS");

    await runMigrationsUpFn({ dbClient: freshClient, migrationsDir });
    const restoredStatus = await getMigrationStatusFn({ dbClient: freshClient, migrationsDir });
    if (restoredStatus.applied.length !== 19 || restoredStatus.pending.length !== 0) {
      throw new Error(
        `Unexpected status after 0017+0018+0019 re-up: ${JSON.stringify(restoredStatus)}`,
      );
    }
    const ctxRestoredUp = await freshClient.query("SELECT to_regprocedure($1) AS fn_oid", [
      ctxFnSig,
    ]);
    if (!ctxRestoredUp.rows[0]?.fn_oid) {
      throw new Error("Expected app.get_reminder_email_context to be restored after 0019 reapply.");
    }
    logger("[verify-migrations] Fresh 0017+0018+0019 re-apply: PASS");

    const v1 = await freshClient.query(
      "SELECT has_function_privilege('public', 'app.reserve_ai_budget(text, integer, integer, integer)', 'EXECUTE') AS pub_exec",
    );
    if (v1.rows[0]?.pub_exec !== false) {
      throw new Error("PUBLIC unexpectedly retains EXECUTE on v1 app.reserve_ai_budget.");
    }
    logger("[verify-migrations] Fresh v1 reserve_ai_budget PUBLIC EXECUTE=false: PASS");

    const ctxPub = await freshClient.query(
      "SELECT has_function_privilege('public', $1, 'EXECUTE') AS pub_exec",
      [ctxFnSig],
    );
    if (ctxPub.rows[0]?.pub_exec !== false) {
      throw new Error("PUBLIC unexpectedly retains EXECUTE on app.get_reminder_email_context.");
    }
    const ctxRoleAcl = await freshClient.query(
      `SELECT r.rolname,
              has_function_privilege(r.rolname, p.oid, 'EXECUTE') AS can_exec
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_roles r ON r.rolname = ANY($1::text[])
       WHERE n.nspname = 'app'
         AND p.proname = 'get_reminder_email_context'`,
      [
        [
          "saved_resources_app",
          "saved_resources_owner",
          "saved_resources_worker",
          "saved_resources_test_app",
          "saved_resources_test_owner",
          "saved_resources_test_worker",
        ],
      ],
    );
    for (const row of ctxRoleAcl.rows) {
      const expectedExec = row.rolname === "saved_resources_worker";
      if (row.can_exec !== expectedExec) {
        throw new Error(
          `Unexpected EXECUTE privilege on app.get_reminder_email_context for ${row.rolname}: ${row.can_exec} (expected ${expectedExec}).`,
        );
      }
    }
    logger("[verify-migrations] Fresh 0019 get_reminder_email_context privilege checks: PASS");

    await safeEndClient(freshClient, freshDb);
    freshClient = undefined;

    // 2) Historical migrations 0001 -> 0014 with real rows, reversible 0014..0006 down/up,
    //    then seeded legacy exhausted email quota upgraded through 0015 -> 0016 proving
    //    ACTUAL app.reserve_email_delivery reservation denial — all on one verified dbClient!
    const historyUrl = dbUrlFor(adminUrl, historyDb);
    historyClient = createClient(historyUrl);
    await historyClient.connect();
    await verifyAdminClusterIdentity(historyClient, {
      ...verifyOptions,
      expectedDatabase: historyDb,
    });

    await runMigrationsUpFn({ dbClient: historyClient, migrationsDir: migDir14 });
    const preStatus = await getMigrationStatusFn({
      dbClient: historyClient,
      migrationsDir: migDir14,
    });
    if (preStatus.applied.length !== 14) {
      throw new Error(`Expected 14 pre-upgrade migrations, got ${preStatus.applied.length}`);
    }

    const userId = `migchk-legacy-${runToken}`;
    const resId = randomUUID();
    const remId = randomUUID();
    const delId = randomUUID();
    const jobId = randomUUID();
    const leaseToken = randomUUID();
    const dueAt = new Date(Date.now() - 5_000);
    dueAt.setMilliseconds(0);
    const dueEpochMs = dueAt.getTime();
    const occKey = `rem:${remId}:v1:due:${dueEpochMs}`;
    const today = new Date().toISOString().slice(0, 10);
    const unicodeUserId = `migchk-🔐-${"é".repeat(24)}`;
    const globalHourKey = `global:hour:${today}T${String(new Date().getUTCHours()).padStart(2, "0")}`;
    const globalDayKey = `global:day:${today}`;

    await historyClient.query(
      "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, 'Drill User', 'drill@example.invalid', true)",
      [userId],
    );
    await historyClient.query(
      "INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title) VALUES ($1, $2, 'https://example.com/keep', 'https://example.com/keep', 'Keep Across Down/Up')",
      [resId, userId],
    );
    await historyClient.query(
      "INSERT INTO app.background_jobs (id, user_id, resource_id, job_type, idempotency_key, payload, status) VALUES ($1, $2, $3, 'test.preserve', 'preserve-1', '{}'::jsonb, 'queued')",
      [randomUUID(), userId, resId],
    );

    await runMigrationsDownFn({ dbClient: historyClient, migrationsDir: migDir14 }, 9);
    const at0005 = await getMigrationStatusFn({
      dbClient: historyClient,
      migrationsDir: migDir14,
    });
    if (at0005.applied.length !== 5) {
      throw new Error(
        `Expected 5 migrations after rolling back 0014..0006, got ${at0005.applied.length}`,
      );
    }
    await runMigrationsUpFn({ dbClient: historyClient, migrationsDir: migDir14 });

    const r = await historyClient.query("SELECT user_title FROM app.resources WHERE id = $1", [
      resId,
    ]);
    if (r.rows[0]?.user_title !== "Keep Across Down/Up") {
      throw new Error("Resource row was not preserved across historical 0014..0006 down/up.");
    }
    logger("[verify-migrations] Genuine historical 0014..0006 down/up row preservation: PASS");

    await historyClient.query(
      "INSERT INTO app.user_preferences (user_id, timezone, email_reminders_enabled, in_app_reminders_enabled) VALUES ($1, 'UTC', true, true) ON CONFLICT (user_id) DO UPDATE SET email_reminders_enabled = true",
      [userId],
    );
    await historyClient.query(
      `INSERT INTO app.reminders (id, user_id, resource_id, status, due_at, scheduled_timezone, version)
       VALUES ($1, $2, $3, 'scheduled', $4, 'UTC', 1)`,
      [remId, userId, resId, dueAt.toISOString()],
    );
    await historyClient.query(
      `INSERT INTO app.background_jobs (id, user_id, resource_id, job_type, idempotency_key, payload, status, lease_token, lease_owner, lease_expires_at, last_attempt_at, attempt_count)
       VALUES ($1, $2, $3, 'reminder.send_email', $4, $5::jsonb, 'running', $6, 'w-drill', clock_timestamp() + interval '5 minutes', clock_timestamp(), 1)`,
      [
        jobId,
        userId,
        resId,
        `email:${occKey}`,
        JSON.stringify({
          channel: "email",
          deliveryId: delId,
          reminderId: remId,
          reminderVersion: 1,
          dueAtEpochMs: dueEpochMs,
        }),
        leaseToken,
      ],
    );
    await historyClient.query(
      `INSERT INTO app.notification_deliveries (id, user_id, resource_id, reminder_id, reminder_version, due_at, channel, occurrence_key, status, attempt_count, max_attempts, active_job_id)
       VALUES ($1, $2, $3, $4, 1, $5, 'email', $6, 'pending', 0, 3, $7)`,
      [delId, userId, resId, remId, dueAt.toISOString(), occKey, jobId],
    );
    await historyClient.query(
      `INSERT INTO app.email_delivery_quotas (bucket_key, sent_count, window_end, updated_at) VALUES
        ($1, 20, now() + interval '1 day', now()),
        ($2, 3, now() + interval '1 day', now()),
        ($3, 9, now() + interval '1 day', now()),
        ($4, 17, now() + interval '1 hour', now()),
        ($5, 42, now() + interval '1 day', now())`,
      [
        `user:${userId}:day:${today}`,
        `u:${sha256Hex(userId)}:day:${today}`,
        `user:${unicodeUserId}:day:${today}`,
        globalHourKey,
        globalDayKey,
      ],
    );

    await runMigrationsUpFn({ dbClient: historyClient, migrationsDir });
    const afterUpgrade = await getMigrationStatusFn({ dbClient: historyClient, migrationsDir });
    if (afterUpgrade.applied.length !== 19 || afterUpgrade.pending.length !== 0) {
      throw new Error(`Unexpected post-upgrade status: ${JSON.stringify(afterUpgrade)}`);
    }

    const qRows = await historyClient.query(
      "SELECT bucket_key, sent_count FROM app.email_delivery_quotas",
    );
    const map = new Map(qRows.rows.map((row) => [row.bucket_key, Number(row.sent_count)]));
    if (map.has(`user:${userId}:day:${today}`)) {
      throw new Error("Legacy raw user ID quota row was not removed by 0016.");
    }
    if (map.has(`user:${unicodeUserId}:day:${today}`)) {
      throw new Error("Legacy Unicode raw user ID quota row was not removed by 0016.");
    }
    if (map.get(`u:${sha256Hex(userId)}:day:${today}`) !== 23) {
      throw new Error(
        `Expected summed hashed quota 23, got ${map.get(`u:${sha256Hex(userId)}:day:${today}`)}`,
      );
    }
    if (map.get(`u:${sha256Hex(unicodeUserId)}:day:${today}`) !== 9) {
      throw new Error(
        `Expected Unicode hashed quota 9, got ${map.get(`u:${sha256Hex(unicodeUserId)}:day:${today}`)}`,
      );
    }
    if (map.get(globalHourKey) !== 17 || map.get(globalDayKey) !== 42) {
      throw new Error("Global quota rows were altered by 0016 backfill.");
    }

    const denied = await historyClient.query(
      "SELECT outcome, reason_code FROM app.reserve_email_delivery($1, $2, 'w-drill', $3, $4, 1, $5, 100, 500, 20, 'mock', NULL, NULL)",
      [jobId, leaseToken, delId, remId, dueEpochMs],
    );
    if (
      denied.rows[0]?.outcome !== "quota_limited" ||
      denied.rows[0]?.reason_code !== "USER_DAILY_QUOTA_EXCEEDED"
    ) {
      throw new Error(
        `Expected USER_DAILY_QUOTA_EXCEEDED post-backfill, got ${JSON.stringify(denied.rows[0])}`,
      );
    }
    logger(
      "[verify-migrations] Seeded 0014->0016 quota backfill (20+3=23) & actual reserve_email_delivery denial (USER_DAILY_QUOTA_EXCEEDED): PASS",
    );

    await runMigrationsDownFn({ dbClient: historyClient, migrationsDir }, 3);
    let upgradedRefused = false;
    try {
      await runMigrationsDownFn({ dbClient: historyClient, migrationsDir }, 1);
    } catch (err) {
      upgradedRefused = /forward-only/i.test(String(err));
    }
    if (!upgradedRefused) {
      throw new Error("Expected upgraded 0016 rollback refusal.");
    }
    logger("[verify-migrations] Upgraded 0016 forward-only rollback refusal: PASS");
    await runMigrationsUpFn({ dbClient: historyClient, migrationsDir });

    verificationResult = {
      createdDatabases: [...createdDatabases],
      cleanedDatabases,
      runToken,
    };
  } catch (err) {
    primaryError = err;
  } finally {
    await safeEndClient(freshClient, freshDb);
    await safeEndClient(historyClient, historyDb);

    // Attempt deletion of EVERY database created by this execution without short-circuiting.
    for (const db of createdDatabases) {
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
        cleanedDatabases.push(db);
      } catch (err) {
        cleanupFailures.push({ target: db, meta: toSafeErrorMeta(err) });
      }
    }

    await safeEndClient(adminClient, "postgres");

    if (migDir14) {
      try {
        fs.rmSync(migDir14, { recursive: true, force: true });
      } catch (err) {
        cleanupFailures.push({ target: "temp-mig-dir", meta: toSafeErrorMeta(err) });
      }
    }
  }

  if (cleanupFailures.length > 0) {
    errorLogger(
      JSON.stringify({
        level: "error",
        script: "verify-migration-history",
        event: "cleanup_failed",
        failures: cleanupFailures,
      }),
    );
  }

  // Preserve the original verification error if both verification and cleanup fail.
  if (primaryError !== null) {
    throw primaryError;
  }

  if (cleanupFailures.length > 0) {
    const failedTargets = cleanupFailures.map((f) => f.target).join(", ");
    throw new Error(
      `Refusing to report success: disposable migration verification cleanup failed for: ${failedTargets}.`,
    );
  }

  return verificationResult;
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  loadScopedEnvFile(".env.admin");
  runMigrationHistoryVerification().catch((error) => {
    const isSafeMessage =
      error instanceof Error &&
      (error.message.startsWith("Missing required environment variable:") ||
        error.message.startsWith("Refusing bootstrap:") ||
        error.message.startsWith("Refusing migration verification:") ||
        error.message.startsWith("Refusing to report success:") ||
        error.message.startsWith("Expected ") ||
        error.message.startsWith("Unexpected "));
    console.error(
      JSON.stringify({
        level: "fatal",
        script: "verify-migration-history",
        ...(isSafeMessage ? { error: error.message } : toSafeErrorMeta(error)),
      }),
    );
    process.exit(1);
  });
}
