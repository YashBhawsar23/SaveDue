import { pathToFileURL } from "node:url";
import pg from "pg";
import { toSafeErrorMeta } from "../packages/shared/dist/logging.js";
import {
  getMigrationStatus,
  loadMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
  runMigrationsUp,
  validateProductionDatabaseUrl,
  verifyConnectedDatabaseIdentity,
} from "../packages/database/dist/index.js";

/**
 * Explicit production migration workflow for managed PostgreSQL (e.g. Neon).
 *
 * Safety invariants:
 * - NEVER loads local `.env`, `.env.migrate`, `.env.test`, or `.env.admin` files.
 * - Requires explicit `--confirm-production` flag.
 * - Supports ONLY `status` and `up` (never automatic rollback or reset).
 * - Enforces `sslmode=verify-full` + explicit `{ rejectUnauthorized: true, minVersion: "TLSv1.2" }`.
 * - Rejects ambiguous override parameters and pooled hostnames (`-pooler`).
 * - Verifies connected database & restricted role identity BEFORE any mutation.
 * - Reuses the exact single pre-verified `pg.Client` for `node-pg-migrate`.
 * - Never prints connection strings, credentials, or raw error details.
 */
export async function runProdMigrateCommand({
  argv = process.argv,
  env = process.env,
  createClient = (connectionString, ssl) =>
    new pg.Client({
      connectionString,
      ssl,
      connectionTimeoutMillis: 10000,
      query_timeout: 30000,
    }),
  migrateUpFn = runMigrationsUp,
  statusFn = getMigrationStatus,
  log = (msg) => console.log(`[db:migrate:prod] ${msg}`),
} = {}) {
  const action = argv[2] ?? "status";
  const confirmed = argv.includes("--confirm-production");

  if (action !== "status" && action !== "up") {
    throw new Error(
      `Refusing production migration action "${action}". Only "status" and "up" are permitted.`,
    );
  }
  if (!confirmed) {
    throw new Error(
      "Refusing production migration without explicit --confirm-production authorisation flag.",
    );
  }

  const databaseUrl = loadMigrationDatabaseUrl(env);
  const ssl = validateProductionDatabaseUrl(databaseUrl);
  const target = parseEffectiveConnectionTarget(databaseUrl);

  if (/-pooler\b/i.test(target.host)) {
    throw new Error(
      "Refusing production migration: pooled connection hostname detected. Use a DIRECT non-pooled PostgreSQL endpoint for migrations.",
    );
  }

  const redacted = redactDatabaseUrl(databaseUrl);
  const client = createClient(databaseUrl, ssl);
  await client.connect();
  try {
    await verifyConnectedDatabaseIdentity(client, {
      expectedDatabase: target.database,
      expectedRole: target.username,
      requireRestricted: true,
    });

    if (action === "status") {
      const status = await statusFn({ dbClient: client });
      return { action: "status", target: redacted, ...status };
    }

    const applied = await migrateUpFn({ dbClient: client, log });
    return { action: "up", target: redacted, applied };
  } finally {
    await client.end();
  }
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runProdMigrateCommand()
    .then((output) => {
      console.log(JSON.stringify(output));
    })
    .catch((error) => {
      const isSafeMessage =
        error instanceof Error &&
        (error.message.startsWith("Invalid DATABASE_") ||
          error.message.startsWith("Invalid production DATABASE_URL") ||
          error.message.startsWith("Refusing ") ||
          error.message.startsWith("Connected "));
      console.error(
        JSON.stringify({
          level: "fatal",
          script: "db-migrate-prod",
          ...(isSafeMessage ? { error: error.message } : toSafeErrorMeta(error)),
        }),
      );
      process.exit(1);
    });
}
