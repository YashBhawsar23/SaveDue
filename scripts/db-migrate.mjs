import { pathToFileURL } from "node:url";
import pg from "pg";
import { loadScopedEnvFile, readScopedEnvFile } from "../packages/shared/dist/env.js";
import { toSafeErrorMeta } from "../packages/shared/dist/logging.js";
import {
  assertSameTestDatabaseTarget,
  getMigrationStatus,
  isLoopbackHost,
  loadMigrationDatabaseUrl,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "../packages/database/dist/index.js";

const FORBIDDEN_TEST_MIGRATION_ROLES = new Set([
  "postgres",
  "saved_resources_migrator",
  "saved_resources_app",
]);

function parseArgs(argv) {
  const action = argv[2] ?? "status";
  const isTestTarget = argv.includes("--target=test");
  const confirmed = argv.includes("--confirm");
  return { action, isTestTarget, confirmed };
}

/**
 * Resolves and validates the migration URL for either `dev` or `test` targets.
 * For `test`, cross-checks dev env files read-only without injecting privileged
 * dev credentials into `process.env`.
 */
export function resolveMigrationTarget({ isTestTarget, env = process.env, disallowedDevEnv = {} }) {
  if (isTestTarget) {
    const databaseUrl = loadTestMigrationDatabaseUrl(env, disallowedDevEnv);
    const effectiveTarget = parseEffectiveConnectionTarget(databaseUrl);

    if (FORBIDDEN_TEST_MIGRATION_ROLES.has(effectiveTarget.username)) {
      throw new Error(
        `Refusing test migration: role "${effectiveTarget.username}" is not a dedicated test migration role.`,
      );
    }

    if (env.DATABASE_TEST_URL?.trim()) {
      assertSameTestDatabaseTarget(env.DATABASE_TEST_URL, databaseUrl);
    }

    return { databaseUrl, effectiveTarget, isTestTarget: true };
  }

  const databaseUrl = loadMigrationDatabaseUrl(env);
  const effectiveTarget = parseEffectiveConnectionTarget(databaseUrl);
  if (effectiveTarget.ambiguousParams.length > 0) {
    throw new Error(
      `Refusing migration: URL contains disallowed query parameters (${effectiveTarget.ambiguousParams.join(", ")}).`,
    );
  }
  return { databaseUrl, effectiveTarget, isTestTarget: false };
}

/**
 * Executes migration action using a single pre-verified `pg.Client` so target
 * verification cannot be bypassed by a second connection.
 */
export async function runMigrateCommand({
  action,
  isTestTarget,
  confirmed = false,
  env = process.env,
  disallowedDevEnv = {},
  createClient = (connectionString) =>
    new pg.Client({
      connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 15000,
    }),
  migrateUpFn = runMigrationsUp,
  migrateDownFn = runMigrationsDown,
  statusFn = getMigrationStatus,
  log = (msg) => console.log(`[db:migrate] ${msg}`),
}) {
  const { databaseUrl, effectiveTarget } = resolveMigrationTarget({
    isTestTarget,
    env,
    disallowedDevEnv,
  });
  const redacted = redactDatabaseUrl(databaseUrl);

  if (action !== "up" && action !== "status" && action !== "down") {
    throw new Error(`Unknown migration action "${action}". Expected: up | status | down`);
  }

  if (action === "down") {
    const isProd = env.NODE_ENV === "production";
    const isLocal = isLoopbackHost(effectiveTarget.host);
    if ((isProd || !isLocal) && !confirmed) {
      throw new Error(
        "Refusing rollback against non-local or production database without explicit --confirm flag.",
      );
    }
  }

  const client = createClient(databaseUrl);
  await client.connect();
  try {
    // Verify connected database and role identity BEFORE any migration or query.
    await verifyConnectedDatabaseIdentity(client, {
      expectedDatabase: effectiveTarget.database,
      expectedRole: effectiveTarget.username,
      requireRestricted: true,
    });

    if (action === "up") {
      const applied = await migrateUpFn({ dbClient: client, log });
      return { action: "up", target: redacted, applied };
    }

    if (action === "status") {
      const status = await statusFn({ dbClient: client });
      return { action: "status", target: redacted, ...status };
    }

    const reverted = await migrateDownFn({ dbClient: client, log }, 1);
    return { action: "down", target: redacted, reverted };
  } finally {
    await client.end();
  }
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const { action, isTestTarget, confirmed } = parseArgs(process.argv);
  loadScopedEnvFile(isTestTarget ? ".env.test" : ".env.migrate");

  const disallowedDevEnv = isTestTarget
    ? {
        ...readScopedEnvFile(".env"),
        ...readScopedEnvFile(".env.migrate"),
        ...readScopedEnvFile(".env.admin"),
        ...process.env,
      }
    : {};

  runMigrateCommand({
    action,
    isTestTarget,
    confirmed,
    env: process.env,
    disallowedDevEnv,
  })
    .then((output) => {
      console.log(JSON.stringify(output));
    })
    .catch((error) => {
      const isSafeMessage =
        error instanceof Error &&
        (error.message.startsWith("Invalid DATABASE_") ||
          error.message.startsWith("Refusing ") ||
          error.message.startsWith("Connected ") ||
          error.message.startsWith("Unknown migration action"));
      console.error(
        JSON.stringify({
          level: "fatal",
          script: "db-migrate",
          ...(isSafeMessage ? { error: error.message } : toSafeErrorMeta(error)),
        }),
      );
      process.exit(1);
    });
}
