import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { findWorkspaceRoot, loadScopedEnvFile } from "../packages/shared/dist/env.js";
import { toSafeErrorMeta } from "../packages/shared/dist/logging.js";
import {
  isLoopbackHost,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
} from "../packages/database/dist/config.js";

const DEV_DB = "saved_resources_dev";
const TEST_DB = "saved_resources_test";

const DEV_MIGRATOR_ROLE = "saved_resources_migrator";
const DEV_APP_ROLE = "saved_resources_app";
const DEV_WORKER_ROLE = "saved_resources_worker";
const DEV_OWNER_ROLE = "saved_resources_owner";
const TEST_MIGRATOR_ROLE = "saved_resources_test_migrator";
const TEST_APP_ROLE = "saved_resources_test_app";
const TEST_WORKER_ROLE = "saved_resources_test_worker";
const TEST_OWNER_ROLE = "saved_resources_test_owner";

function requireEnv(name, env = process.env) {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function escapeLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function normalizePathForComparison(p, platform = process.platform) {
  const normalized = path.normalize(p).replace(/[\\/]+$/, "");
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Validates that `ADMIN_DATABASE_URL` targets either:
 * 1. The approved isolated local cluster (`loopback` on `LOCAL_PG_PORT`, default 55432, never 5432), OR
 * 2. An explicitly authorised disposable CI PostgreSQL instance (`CI=true`, `ALLOW_CI_DB_BOOTSTRAP=true`,
 *    `NODE_ENV !== "production"`, loopback host).
 */
export function validateAdminBootstrapTarget(adminUrl, env = process.env) {
  const target = parseEffectiveConnectionTarget(adminUrl);

  if (target.ambiguousParams.length > 0) {
    throw new Error(
      `Refusing bootstrap: ADMIN_DATABASE_URL contains disallowed query parameters (${target.ambiguousParams.join(", ")}).`,
    );
  }

  if (!isLoopbackHost(target.host)) {
    throw new Error("Refusing bootstrap: ADMIN_DATABASE_URL must target a loopback host only.");
  }

  if (target.database !== "postgres") {
    throw new Error(
      `Refusing bootstrap: ADMIN_DATABASE_URL must connect to the "postgres" admin database (got "${target.database}").`,
    );
  }

  const hasCiFlags = env.CI === "true" && env.ALLOW_CI_DB_BOOTSTRAP === "true";
  if (hasCiFlags && env.NODE_ENV === "production") {
    throw new Error(
      "Refusing bootstrap: CI bootstrap override is strictly forbidden when NODE_ENV=production.",
    );
  }

  const expectedLocalPort = Number((env.LOCAL_PG_PORT ?? "").trim() || 55432);

  if (!hasCiFlags) {
    if (
      !Number.isInteger(expectedLocalPort) ||
      expectedLocalPort < 1 ||
      expectedLocalPort > 65535 ||
      expectedLocalPort === 5432
    ) {
      throw new Error("Refusing bootstrap: LOCAL_PG_PORT must be a non-5432 port (1-65535).");
    }
    if (target.port !== expectedLocalPort) {
      throw new Error(
        `Refusing bootstrap: unexpected port ${target.port} (expected isolated local port ${expectedLocalPort}).`,
      );
    }
  }

  return { ...target, allowCi: hasCiFlags };
}

/**
 * Performs read-only identity verification on an established administrative
 * connection BEFORE any privileged DDL/role/privilege mutation occurs.
 */
export async function verifyAdminClusterIdentity(
  client,
  {
    expectedDatabase,
    expectedPort,
    expectedRole,
    expectedDataDir,
    allowCi = false,
    realpathFn = fs.realpathSync,
    platform = process.platform,
  },
) {
  const res = await client.query(`
    SELECT
      current_database() AS db,
      current_user AS role,
      inet_server_port() AS server_port,
      current_setting('data_directory', true) AS data_dir,
      r.rolsuper,
      r.rolcreaterole,
      r.rolcreatedb
    FROM pg_roles r
    WHERE r.rolname = current_user
  `);

  const row = res.rows?.[0];
  if (!row) {
    throw new Error("Refusing bootstrap: could not verify connected PostgreSQL identity.");
  }

  if (row.db !== expectedDatabase) {
    throw new Error(
      `Refusing bootstrap: connected database mismatch (expected "${expectedDatabase}", got "${row.db}").`,
    );
  }

  if (expectedRole && row.role !== expectedRole) {
    throw new Error(
      `Refusing bootstrap: connected role mismatch (expected "${expectedRole}", got "${row.role}").`,
    );
  }

  if (!row.rolsuper) {
    throw new Error(
      `Refusing bootstrap: role "${row.role}" lacks required superuser privilege for cluster bootstrap.`,
    );
  }

  if (Number(row.server_port) !== expectedPort) {
    throw new Error(
      `Refusing bootstrap: connected server port mismatch (expected ${expectedPort}, got ${row.server_port ?? "null"}).`,
    );
  }

  if (!allowCi) {
    if (!row.data_dir || typeof row.data_dir !== "string" || row.data_dir.trim() === "") {
      throw new Error(
        "Refusing bootstrap: server data_directory is unavailable or inaccessible; cannot confirm isolated project cluster.",
      );
    }

    let realServerDir;
    let realExpectedDir;
    try {
      realServerDir = realpathFn(row.data_dir);
      realExpectedDir = realpathFn(expectedDataDir);
    } catch {
      throw new Error(
        "Refusing bootstrap: unable to canonicalise server or expected cluster data_directory.",
      );
    }

    if (
      normalizePathForComparison(realServerDir, platform) !==
      normalizePathForComparison(realExpectedDir, platform)
    ) {
      throw new Error(
        "Refusing bootstrap: connected PostgreSQL data_directory does not match the project's isolated .local/pgdata cluster.",
      );
    }
  }

  return {
    database: row.db,
    role: row.role,
    serverPort: Number(row.server_port),
    dataDir: row.data_dir ?? null,
  };
}

async function ensureRole(client, roleName, password) {
  const existsRes = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [roleName]);
  const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT PASSWORD ${escapeLiteral(password)}`;
  if (existsRes.rowCount === 0) {
    await client.query(`CREATE ROLE "${roleName}" ${attrs}`);
    console.log(`[db:bootstrap-roles] Created role ${roleName}`);
  } else {
    await client.query(`ALTER ROLE "${roleName}" ${attrs}`);
    console.log(`[db:bootstrap-roles] Updated role ${roleName}`);
  }
}

async function ensureDatabase(client, dbName) {
  const existsRes = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (existsRes.rowCount === 0) {
    await client.query(`CREATE DATABASE "${dbName}" ENCODING 'UTF8' TEMPLATE template0`);
    console.log(`[db:bootstrap-roles] Created database ${dbName}`);
  } else {
    console.log(`[db:bootstrap-roles] Database ${dbName} already exists`);
  }
}

async function revokeCrossDatabaseAccess(client, dbName, blockedRoles) {
  await client.query(`REVOKE ALL ON DATABASE "${dbName}" FROM PUBLIC`);
  for (const role of blockedRoles) {
    await client.query(`REVOKE ALL ON DATABASE "${dbName}" FROM "${role}"`);
  }
}

async function configureDatabasePrivileges(
  adminUrl,
  {
    dbName,
    migratorRole,
    appRole,
    workerRole,
    ownerRole,
    blockedRoles,
    verifyOptions,
    createClient,
  },
) {
  const parsed = new URL(adminUrl);
  parsed.pathname = `/${dbName}`;
  const dbClient = createClient(parsed.toString());

  await dbClient.connect();
  try {
    await verifyAdminClusterIdentity(dbClient, {
      ...verifyOptions,
      expectedDatabase: dbName,
    });

    await dbClient.query(`REVOKE ALL ON DATABASE "${dbName}" FROM PUBLIC`);
    for (const role of blockedRoles) {
      await dbClient.query(`REVOKE ALL ON DATABASE "${dbName}" FROM "${role}"`);
    }
    await dbClient.query(
      `GRANT CONNECT, CREATE, TEMPORARY ON DATABASE "${dbName}" TO "${migratorRole}"`,
    );
    await dbClient.query(`GRANT CONNECT ON DATABASE "${dbName}" TO "${appRole}"`);
    await dbClient.query(`GRANT CONNECT ON DATABASE "${dbName}" TO "${workerRole}"`);
    await dbClient.query(`GRANT CONNECT ON DATABASE "${dbName}" TO "${ownerRole}"`);

    await dbClient.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");

    await dbClient.query(`CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION "${migratorRole}"`);
    await dbClient.query(`ALTER SCHEMA app OWNER TO "${migratorRole}"`);
    await dbClient.query("REVOKE ALL ON SCHEMA app FROM PUBLIC");
    for (const role of blockedRoles) {
      await dbClient.query(`REVOKE ALL ON SCHEMA app FROM "${role}"`);
    }
    await dbClient.query(`GRANT USAGE, CREATE ON SCHEMA app TO "${migratorRole}"`);
    await dbClient.query(`GRANT USAGE ON SCHEMA app TO "${appRole}"`);
    await dbClient.query(`GRANT USAGE ON SCHEMA app TO "${workerRole}"`);
    await dbClient.query(`GRANT USAGE ON SCHEMA app TO "${ownerRole}"`);

    // Column-owned sequences follow their parent table automatically when ALTER TABLE OWNER runs.
    const objectsRes = await dbClient.query(
      `SELECT c.relname, c.relkind
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'app'
         AND (
           c.relkind IN ('r', 'p')
           OR (
             c.relkind = 'S'
             AND NOT EXISTS (
               SELECT 1 FROM pg_depend d
               WHERE d.objid = c.oid
                 AND d.deptype IN ('a', 'i')
                 AND d.classid = 'pg_class'::regclass
             )
           )
         )
       ORDER BY CASE WHEN c.relkind IN ('r', 'p') THEN 0 ELSE 1 END, c.relname ASC`,
    );
    for (const row of objectsRes.rows) {
      const quoted = `"${String(row.relname).replaceAll('"', '""')}"`;
      if (row.relkind === "S") {
        await dbClient.query(`ALTER SEQUENCE app.${quoted} OWNER TO "${migratorRole}"`);
      } else {
        await dbClient.query(`ALTER TABLE app.${quoted} OWNER TO "${migratorRole}"`);
      }
    }

    for (const oldRole of [DEV_MIGRATOR_ROLE, TEST_MIGRATOR_ROLE]) {
      for (const targetRole of [
        DEV_APP_ROLE,
        TEST_APP_ROLE,
        DEV_WORKER_ROLE,
        TEST_WORKER_ROLE,
        DEV_OWNER_ROLE,
        TEST_OWNER_ROLE,
      ]) {
        await dbClient.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE "${oldRole}" IN SCHEMA app REVOKE ALL ON TABLES FROM "${targetRole}"`,
        );
        await dbClient.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE "${oldRole}" IN SCHEMA app REVOKE ALL ON SEQUENCES FROM "${targetRole}"`,
        );
      }
    }

    // FIX-S17R-07: Revoke any historical cross-environment grants (e.g. from migrations 0003/0004)
    // across all existing tables, sequences, and functions in schema app.
    for (const role of blockedRoles) {
      await dbClient.query(`REVOKE ALL ON ALL TABLES IN SCHEMA app FROM "${role}"`);
      await dbClient.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM "${role}"`);
      await dbClient.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM "${role}"`);
    }

    // Stage 17.1: Strictly revoke everything from the dedicated owner role before granting
    // ONLY column-level SELECT (id, email, email_verified, created_at) on app.users.
    await dbClient.query(`REVOKE ALL ON ALL TABLES IN SCHEMA app FROM "${ownerRole}"`);
    await dbClient.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM "${ownerRole}"`);
    await dbClient.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM "${ownerRole}"`);
    const usersCheck = await dbClient.query("SELECT to_regclass('app.users') AS oid");
    if (usersCheck.rows[0]?.oid) {
      await dbClient.query(
        `GRANT SELECT (id, email, email_verified, created_at) ON TABLE app.users TO "${ownerRole}"`,
      );
    }

    // Keep superseded v1 app.reserve_ai_budget revoked from non-owner roles if present.
    const v1BudgetCheck = await dbClient.query(
      `SELECT to_regprocedure('app.reserve_ai_budget(text,integer,integer,integer)') AS oid`,
    );
    if (v1BudgetCheck.rows[0]?.oid) {
      await dbClient.query(
        "REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM PUBLIC",
      );
      await dbClient.query(
        `REVOKE ALL ON FUNCTION app.reserve_ai_budget(text, integer, integer, integer) FROM "${appRole}", "${workerRole}"`,
      );
    }

    const pgmigCheck = await dbClient.query("SELECT to_regclass('app.pgmigrations') AS oid");
    if (pgmigCheck.rows[0]?.oid) {
      await dbClient.query("REVOKE ALL ON TABLE app.pgmigrations FROM PUBLIC");
      for (const role of [appRole, workerRole, ...blockedRoles]) {
        await dbClient.query(`REVOKE ALL ON TABLE app.pgmigrations FROM "${role}"`);
      }
    }

    const metaCheck = await dbClient.query("SELECT to_regclass('app.foundation_metadata') AS oid");
    if (metaCheck.rows[0]?.oid) {
      await dbClient.query("REVOKE ALL ON TABLE app.foundation_metadata FROM PUBLIC");
      for (const role of blockedRoles) {
        await dbClient.query(`REVOKE ALL ON TABLE app.foundation_metadata FROM "${role}"`);
      }
      await dbClient.query(`REVOKE ALL ON TABLE app.foundation_metadata FROM "${appRole}"`);
      await dbClient.query(`GRANT SELECT ON TABLE app.foundation_metadata TO "${appRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.foundation_metadata FROM "${workerRole}"`);
      await dbClient.query(`GRANT SELECT ON TABLE app.foundation_metadata TO "${workerRole}"`);
    }

    // Re-apply idempotent queue privileges & RLS policies when app.background_jobs exists.
    const jobsCheck = await dbClient.query("SELECT to_regclass('app.background_jobs') AS oid");
    if (jobsCheck.rows[0]?.oid) {
      await dbClient.query("REVOKE ALL ON TABLE app.background_jobs FROM PUBLIC");
      for (const role of blockedRoles) {
        await dbClient.query(`REVOKE ALL ON TABLE app.background_jobs FROM "${role}"`);
      }
      await dbClient.query(`REVOKE ALL ON TABLE app.background_jobs FROM "${workerRole}"`);
      await dbClient.query(`GRANT SELECT, DELETE ON TABLE app.background_jobs TO "${workerRole}"`);
      await dbClient.query(
        `GRANT UPDATE (status, run_at, updated_at, attempt_count, lease_token, lease_owner, lease_expires_at, last_attempt_at, completed_at, last_error_code) ON TABLE app.background_jobs TO "${workerRole}"`,
      );
      await dbClient.query(
        "DROP POLICY IF EXISTS pol_bg_jobs_worker_select ON app.background_jobs",
      );
      await dbClient.query(
        "DROP POLICY IF EXISTS pol_bg_jobs_worker_update ON app.background_jobs",
      );
      await dbClient.query(
        "DROP POLICY IF EXISTS pol_bg_jobs_worker_delete ON app.background_jobs",
      );
      await dbClient.query(
        `CREATE POLICY pol_bg_jobs_worker_select ON app.background_jobs FOR SELECT TO "${workerRole}" USING (true)`,
      );
      await dbClient.query(
        `CREATE POLICY pol_bg_jobs_worker_update ON app.background_jobs FOR UPDATE TO "${workerRole}" USING (true) WITH CHECK (true)`,
      );
      await dbClient.query(
        `CREATE POLICY pol_bg_jobs_worker_delete ON app.background_jobs FOR DELETE TO "${workerRole}" USING (status IN ('succeeded', 'dead_letter', 'cancelled'))`,
      );
      // Keep app runtime role narrowed when migration 0008 columns exist (FK cascades run as owner).
      const has0008 = await dbClient.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'app' AND table_name = 'background_jobs' AND column_name = 'request_schedule_kind'`,
      );
      if (has0008.rowCount && has0008.rowCount > 0) {
        await dbClient.query(`REVOKE DELETE ON TABLE app.background_jobs FROM "${appRole}"`);
        await dbClient.query("DROP POLICY IF EXISTS pol_bg_jobs_app_delete ON app.background_jobs");
      }
    }

    // Re-apply idempotent Stage 12 notification table & SECURITY DEFINER RPC privileges.
    const notifCheck = await dbClient.query("SELECT to_regclass('app.notifications') AS oid");
    if (notifCheck.rows[0]?.oid) {
      await dbClient.query("REVOKE ALL ON TABLE app.notifications FROM PUBLIC");
      await dbClient.query("REVOKE ALL ON TABLE app.notification_deliveries FROM PUBLIC");
      await dbClient.query("REVOKE ALL ON TABLE app.email_delivery_quotas FROM PUBLIC");
      await dbClient.query("REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM PUBLIC");
      for (const role of blockedRoles) {
        await dbClient.query(`REVOKE ALL ON TABLE app.notifications FROM "${role}"`);
        await dbClient.query(`REVOKE ALL ON TABLE app.notification_deliveries FROM "${role}"`);
        await dbClient.query(`REVOKE ALL ON TABLE app.email_delivery_quotas FROM "${role}"`);
        await dbClient.query(`REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM "${role}"`);
      }

      await dbClient.query(`REVOKE ALL ON TABLE app.notifications FROM "${appRole}"`);
      await dbClient.query(`GRANT SELECT, DELETE ON TABLE app.notifications TO "${appRole}"`);
      await dbClient.query(`GRANT UPDATE (read_at) ON TABLE app.notifications TO "${appRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.notification_deliveries FROM "${appRole}"`);
      await dbClient.query(`GRANT SELECT ON TABLE app.notification_deliveries TO "${appRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.email_delivery_quotas FROM "${appRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM "${appRole}"`);

      await dbClient.query(`REVOKE ALL ON TABLE app.notifications FROM "${workerRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.notification_deliveries FROM "${workerRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.email_delivery_quotas FROM "${workerRole}"`);
      await dbClient.query(`REVOKE ALL ON TABLE app.email_unsubscribe_tokens FROM "${workerRole}"`);

      const workerFns = [
        "app.discover_due_reminders(integer, boolean, integer, integer)",
        "app.deliver_in_app_notification(uuid, uuid, text, uuid, uuid, integer, bigint)",
        "app.reserve_email_delivery(uuid, uuid, text, uuid, uuid, integer, bigint, integer, integer, integer, text, text, integer)",
        "app.finalize_email_delivery(uuid, uuid, text, uuid, uuid, text, text, text, integer)",
        "app.cleanup_old_notification_quotas(integer)",
        "app.cleanup_expired_unsubscribe_tokens(integer)",
      ];
      const appFns = [
        "app.lookup_email_unsubscribe_token(text)",
        "app.confirm_email_unsubscribe_token(text)",
        "app.revoke_user_unsubscribe_tokens(text)",
      ];
      for (const fn of workerFns) {
        await dbClient.query(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC`);
        await dbClient.query(`REVOKE EXECUTE ON FUNCTION ${fn} FROM "${appRole}"`);
        await dbClient.query(`GRANT EXECUTE ON FUNCTION ${fn} TO "${workerRole}"`);
      }
      // Migration 0019 (function-only): keep EXECUTE strictly on workerRole when present.
      const ctxFnSig = "app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)";
      const ctxFnCheck = await dbClient.query("SELECT to_regprocedure($1) AS oid", [ctxFnSig]);
      if (ctxFnCheck.rows[0]?.oid) {
        await dbClient.query(`REVOKE ALL ON FUNCTION ${ctxFnSig} FROM PUBLIC`);
        await dbClient.query(`REVOKE EXECUTE ON FUNCTION ${ctxFnSig} FROM "${appRole}"`);
        await dbClient.query(`REVOKE EXECUTE ON FUNCTION ${ctxFnSig} FROM "${ownerRole}"`);
        await dbClient.query(`GRANT EXECUTE ON FUNCTION ${ctxFnSig} TO "${workerRole}"`);
      }
      for (const fn of appFns) {
        await dbClient.query(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC`);
        await dbClient.query(`REVOKE EXECUTE ON FUNCTION ${fn} FROM "${workerRole}"`);
        await dbClient.query(`GRANT EXECUTE ON FUNCTION ${fn} TO "${appRole}"`);
      }

      // Preserve explicit migrator-only policies required under FORCE RLS for pinned SECURITY DEFINER RPCs.
      const definerPolicies = [
        [
          "app.email_delivery_quotas",
          "pol_email_quotas_definer_all",
          "FOR ALL",
          "USING (true) WITH CHECK (true)",
        ],
        [
          "app.email_unsubscribe_tokens",
          "pol_email_unsub_tokens_definer_all",
          "FOR ALL",
          "USING (true) WITH CHECK (true)",
        ],
        ["app.notifications", "pol_notifications_definer_select", "FOR SELECT", "USING (true)"],
        [
          "app.notifications",
          "pol_notifications_definer_insert",
          "FOR INSERT",
          "WITH CHECK (true)",
        ],
        [
          "app.notification_deliveries",
          "pol_notif_deliveries_definer_all",
          "FOR ALL",
          "USING (true) WITH CHECK (true)",
        ],
        ["app.reminders", "pol_reminders_s12_definer_select", "FOR SELECT", "USING (true)"],
        [
          "app.reminders",
          "pol_reminders_s12_definer_update",
          "FOR UPDATE",
          "USING (true) WITH CHECK (true)",
        ],
        ["app.resources", "pol_resources_s12_definer_select", "FOR SELECT", "USING (true)"],
        [
          "app.resources",
          "pol_resources_s12_definer_update",
          "FOR UPDATE",
          "USING (true) WITH CHECK (true)",
        ],
        ["app.user_preferences", "pol_user_prefs_s12_definer_select", "FOR SELECT", "USING (true)"],
        [
          "app.user_preferences",
          "pol_user_prefs_s12_definer_insert",
          "FOR INSERT",
          "WITH CHECK (true)",
        ],
        [
          "app.user_preferences",
          "pol_user_prefs_s12_definer_update",
          "FOR UPDATE",
          "USING (true) WITH CHECK (true)",
        ],
        ["app.background_jobs", "pol_bg_jobs_s12_definer_select", "FOR SELECT", "USING (true)"],
        [
          "app.background_jobs",
          "pol_bg_jobs_s12_definer_insert",
          "FOR INSERT",
          "WITH CHECK (true)",
        ],
        [
          "app.background_jobs",
          "pol_bg_jobs_s12_definer_update",
          "FOR UPDATE",
          "USING (true) WITH CHECK (true)",
        ],
      ];
      for (const [tbl, pol, cmd, clause] of definerPolicies) {
        await dbClient.query(`DROP POLICY IF EXISTS ${pol} ON ${tbl}`);
        await dbClient.query(
          `CREATE POLICY ${pol} ON ${tbl} ${cmd} TO "${migratorRole}" ${clause}`,
        );
      }
    }

    console.log(
      `[db:bootstrap-roles] Configured isolated least-privilege grants for ${dbName} (migrator=${migratorRole}, app=${appRole}, worker=${workerRole}, owner=${ownerRole})`,
    );
  } finally {
    await dbClient.end();
  }
}

/**
 * Orchestrates bootstrap with strict read-only identity preflight before any mutation.
 * Exported for deterministic unit testing with injected client factory.
 */
export async function runBootstrap({
  env = process.env,
  expectedDataDir = path.join(findWorkspaceRoot(), ".local", "pgdata"),
  createClient = (connectionString) =>
    new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
    }),
  realpathFn = fs.realpathSync,
  platform = process.platform,
} = {}) {
  const adminUrl = requireEnv("ADMIN_DATABASE_URL", env);
  const target = validateAdminBootstrapTarget(adminUrl, env);

  const devMigratorPw = requireEnv("MIGRATOR_DB_PASSWORD", env);
  const devAppPw = requireEnv("APP_DB_PASSWORD", env);
  const devWorkerPw = requireEnv("WORKER_DB_PASSWORD", env);
  const devOwnerPw = requireEnv("OWNER_DB_PASSWORD", env);
  const testMigratorPw = requireEnv("TEST_MIGRATOR_DB_PASSWORD", env);
  const testAppPw = requireEnv("TEST_APP_DB_PASSWORD", env);
  const testWorkerPw = requireEnv("TEST_WORKER_DB_PASSWORD", env);
  const testOwnerPw = requireEnv("TEST_OWNER_DB_PASSWORD", env);

  const uniquePasswords = new Set([
    devMigratorPw,
    devAppPw,
    devWorkerPw,
    devOwnerPw,
    testMigratorPw,
    testAppPw,
    testWorkerPw,
    testOwnerPw,
  ]);
  if (uniquePasswords.size !== 8) {
    throw new Error(
      "MIGRATOR_DB_PASSWORD, APP_DB_PASSWORD, WORKER_DB_PASSWORD, OWNER_DB_PASSWORD, TEST_MIGRATOR_DB_PASSWORD, TEST_APP_DB_PASSWORD, TEST_WORKER_DB_PASSWORD, and TEST_OWNER_DB_PASSWORD must all be distinct.",
    );
  }

  const verifyOptions = {
    expectedPort: target.port,
    expectedRole: target.username || "postgres",
    expectedDataDir,
    allowCi: target.allowCi,
    realpathFn,
    platform,
  };

  console.log(
    `[db:bootstrap-roles] Targeting ${redactDatabaseUrl(adminUrl)} (port ${target.port})`,
  );

  const adminClient = createClient(adminUrl);
  await adminClient.connect();
  try {
    // Verify cluster identity BEFORE any role or database mutation.
    await verifyAdminClusterIdentity(adminClient, {
      ...verifyOptions,
      expectedDatabase: "postgres",
    });

    await ensureRole(adminClient, DEV_MIGRATOR_ROLE, devMigratorPw);
    await ensureRole(adminClient, DEV_APP_ROLE, devAppPw);
    await ensureRole(adminClient, DEV_WORKER_ROLE, devWorkerPw);
    await ensureRole(adminClient, DEV_OWNER_ROLE, devOwnerPw);
    await ensureRole(adminClient, TEST_MIGRATOR_ROLE, testMigratorPw);
    await ensureRole(adminClient, TEST_APP_ROLE, testAppPw);
    await ensureRole(adminClient, TEST_WORKER_ROLE, testWorkerPw);
    await ensureRole(adminClient, TEST_OWNER_ROLE, testOwnerPw);

    await ensureDatabase(adminClient, DEV_DB);
    await ensureDatabase(adminClient, TEST_DB);

    await revokeCrossDatabaseAccess(adminClient, "postgres", [
      DEV_MIGRATOR_ROLE,
      DEV_APP_ROLE,
      DEV_WORKER_ROLE,
      DEV_OWNER_ROLE,
      TEST_MIGRATOR_ROLE,
      TEST_APP_ROLE,
      TEST_WORKER_ROLE,
      TEST_OWNER_ROLE,
    ]);
  } finally {
    await adminClient.end();
  }

  await configureDatabasePrivileges(adminUrl, {
    dbName: DEV_DB,
    migratorRole: DEV_MIGRATOR_ROLE,
    appRole: DEV_APP_ROLE,
    workerRole: DEV_WORKER_ROLE,
    ownerRole: DEV_OWNER_ROLE,
    blockedRoles: [TEST_MIGRATOR_ROLE, TEST_APP_ROLE, TEST_WORKER_ROLE, TEST_OWNER_ROLE],
    verifyOptions,
    createClient,
  });

  await configureDatabasePrivileges(adminUrl, {
    dbName: TEST_DB,
    migratorRole: TEST_MIGRATOR_ROLE,
    appRole: TEST_APP_ROLE,
    workerRole: TEST_WORKER_ROLE,
    ownerRole: TEST_OWNER_ROLE,
    blockedRoles: [DEV_MIGRATOR_ROLE, DEV_APP_ROLE, DEV_WORKER_ROLE, DEV_OWNER_ROLE],
    verifyOptions,
    createClient,
  });
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  loadScopedEnvFile(".env.admin");
  runBootstrap().catch((error) => {
    const isSafeMessage =
      error instanceof Error &&
      (error.message.startsWith("Missing required environment variable:") ||
        error.message.startsWith("Refusing bootstrap:") ||
        error.message.includes("must all be distinct"));
    console.error(
      JSON.stringify({
        level: "fatal",
        script: "db-bootstrap-roles",
        ...(isSafeMessage ? { error: error.message } : toSafeErrorMeta(error)),
      }),
    );
    process.exit(1);
  });
}
