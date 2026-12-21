import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runner, type RunnerOption } from "node-pg-migrate";
import pg, { type ClientBase } from "pg";

export const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../migrations",
);
export const MIGRATIONS_SCHEMA = "app";
export const MIGRATIONS_TABLE = "pgmigrations";

export interface MigrationOptions {
  databaseUrl?: string;
  dbClient?: ClientBase;
  migrationsDir?: string;
  schema?: string;
  migrationsTable?: string;
  log?: (message: string) => void;
}

export interface MigrationStatus {
  applied: string[];
  pending: string[];
}

function listSqlMigrationNames(migrationsDir: string): string[] {
  if (!fs.existsSync(migrationsDir)) {
    return [];
  }
  return fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => file.slice(0, -4));
}

function buildRunnerOptions(
  options: MigrationOptions,
  direction: "up" | "down",
  count?: number,
): RunnerOption {
  const schema = options.schema ?? MIGRATIONS_SCHEMA;
  const migrationsTable = options.migrationsTable ?? MIGRATIONS_TABLE;

  const common = {
    dir: options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR,
    direction,
    schema,
    migrationsSchema: schema,
    migrationsTable,
    createSchema: true,
    createMigrationsSchema: true,
    singleTransaction: true,
    noLock: false,
    checkOrder: true,
    ignorePattern: "(^\\.|\\.map$)",
    log: options.log ?? (() => {}),
    ...(count !== undefined ? { count } : {}),
  };

  if (options.dbClient) {
    return { ...common, dbClient: options.dbClient };
  }

  if (!options.databaseUrl) {
    throw new Error("MigrationOptions requires either dbClient or databaseUrl.");
  }

  return { ...common, databaseUrl: options.databaseUrl };
}

/**
 * Applies pending versioned SQL migrations inside a single advisory-locked
 * transaction. When `dbClient` is provided, reuses the exact pre-verified
 * PostgreSQL connection so target verification cannot be bypassed.
 */
export async function runMigrationsUp(options: MigrationOptions): Promise<string[]> {
  const applied = await runner(buildRunnerOptions(options, "up"));
  return applied.map((m) => m.name);
}

/**
 * Rolls back the specified number of applied migrations (defaults to 1 step).
 * Intended strictly for controlled development/test recovery — never called
 * automatically at API startup or in production.
 */
export async function runMigrationsDown(options: MigrationOptions, count = 1): Promise<string[]> {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Rollback count must be a positive integer.");
  }
  const reverted = await runner(buildRunnerOptions(options, "down", count));
  return reverted.map((m) => m.name);
}

/**
 * Reports applied and pending migrations deterministically without mutating schema.
 */
export async function getMigrationStatus(options: MigrationOptions): Promise<MigrationStatus> {
  const schema = options.schema ?? MIGRATIONS_SCHEMA;
  const migrationsTable = options.migrationsTable ?? MIGRATIONS_TABLE;
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;

  const diskNames = listSqlMigrationNames(migrationsDir);
  const ownsClient = !options.dbClient;
  const client =
    options.dbClient ??
    (() => {
      if (!options.databaseUrl) {
        throw new Error("MigrationOptions requires either dbClient or databaseUrl.");
      }
      return new pg.Client({
        connectionString: options.databaseUrl,
        connectionTimeoutMillis: 5000,
        query_timeout: 5000,
      });
    })();

  if (ownsClient && client instanceof pg.Client) {
    await client.connect();
  }
  try {
    const existsRes = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_name = $2
       ) AS exists`,
      [schema, migrationsTable],
    );

    if (!existsRes.rows[0]?.exists) {
      return { applied: [], pending: diskNames };
    }

    const quotedSchema = `"${schema.replaceAll('"', '""')}"`;
    const quotedTable = `"${migrationsTable.replaceAll('"', '""')}"`;
    const appliedRes = await client.query<{ name: string }>(
      `SELECT name FROM ${quotedSchema}.${quotedTable} ORDER BY run_on ASC, name ASC`,
    );

    const applied = appliedRes.rows.map((row) => row.name);
    const appliedSet = new Set(applied);
    const pending = diskNames.filter((name) => !appliedSet.has(name));
    return { applied, pending };
  } finally {
    if (ownsClient && client instanceof pg.Client) {
      await client.end();
    }
  }
}
