import {
  runMigrationsDown,
  runMigrationsUp,
  type MigrationOptions,
} from "@saved-resources/database";
import pg, { type ClientBase } from "pg";

/**
 * Tables touched by reversible migrations 0017–0019, sorted deterministically.
 * Acquiring `ACCESS EXCLUSIVE` locks on these tables immediately after `BEGIN`
 * (before `0017` down runs `REVOKE SELECT ON TABLE app.users` and modifies
 * `pg_class.relacl` ahead of `DROP INDEX app.ix_users_created_at_id`) eliminates
 * the PostgreSQL 40P01 AB-BA deadlock against concurrent `autovacuum: VACUUM ANALYZE`.
 */
export const REVERSIBLE_0017_0019_TABLES = [
  "app.background_jobs",
  "app.email_unsubscribe_tokens",
  "app.notification_deliveries",
  "app.notifications",
  "app.resource_extractions",
  "app.resources",
  "app.sessions",
  "app.users",
  "app.verifications",
] as const;

const QUALIFIED_TABLE_RE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

function assertValidLockTables(lockTables: readonly string[]): void {
  if (lockTables.length === 0) {
    throw new Error("lockTables must contain at least one schema-qualified table name.");
  }
  for (const table of lockTables) {
    if (!QUALIFIED_TABLE_RE.test(table)) {
      throw new Error(`Invalid schema-qualified table identifier for LOCK TABLE: ${table}`);
    }
  }
}

function wrapClientWithBeginLocks(
  rawClient: ClientBase,
  lockTables: readonly string[],
): ClientBase {
  const lockSql = `LOCK TABLE ${lockTables.join(", ")} IN ACCESS EXCLUSIVE MODE`;
  const wrappedQuery: ClientBase["query"] = (async (
    queryTextOrConfig: unknown,
    values?: unknown,
  ) => {
    const isBegin =
      typeof queryTextOrConfig === "string" && queryTextOrConfig.trim().toUpperCase() === "BEGIN";
    if (!isBegin) {
      return rawClient.query(queryTextOrConfig as string, values as unknown[]);
    }
    const beginResult = await rawClient.query(queryTextOrConfig as string, values as unknown[]);
    try {
      await rawClient.query(lockSql);
    } catch (lockError) {
      // node-pg-migrate only sends ROLLBACK for errors thrown inside runMigrations(),
      // not during its opening BEGIN call; clean up the transaction ourselves.
      await rawClient.query("ROLLBACK").catch(() => {});
      throw lockError;
    }
    return beginResult;
  }) as ClientBase["query"];

  return { query: wrappedQuery } as ClientBase;
}

async function runWithPreLocks(
  options: Pick<MigrationOptions, "databaseUrl" | "dbClient" | "log">,
  lockTables: readonly string[],
  helperName: string,
  exec: (lockedClient: ClientBase) => Promise<string[]>,
): Promise<string[]> {
  assertValidLockTables(lockTables);

  if (options.dbClient) {
    return exec(wrapClientWithBeginLocks(options.dbClient, lockTables));
  }

  if (!options.databaseUrl) {
    throw new Error(`${helperName} requires either dbClient or databaseUrl.`);
  }

  const client = new pg.Client({
    connectionString: options.databaseUrl,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    return await exec(wrapClientWithBeginLocks(client, lockTables));
  } finally {
    await client.end();
  }
}

/**
 * Runs `runMigrationsDown()` atomically under `singleTransaction: true` and
 * `node-pg-migrate`'s advisory lock while pre-acquiring `ACCESS EXCLUSIVE`
 * table locks immediately after `BEGIN`, preventing `REVOKE` -> `DROP INDEX`
 * AB-BA deadlocks (`40P01`) against concurrent `autovacuum` workers.
 */
export async function runPreLockedMigrationsDown(
  options: Pick<MigrationOptions, "databaseUrl" | "dbClient" | "log">,
  count = 1,
  lockTables: readonly string[] = REVERSIBLE_0017_0019_TABLES,
): Promise<string[]> {
  return runWithPreLocks(options, lockTables, "runPreLockedMigrationsDown", (lockedClient) =>
    runMigrationsDown(
      {
        ...(options.log ? { log: options.log } : {}),
        dbClient: lockedClient,
      },
      count,
    ),
  );
}

/**
 * Runs `runMigrationsUp()` atomically under `singleTransaction: true` and
 * `node-pg-migrate`'s advisory lock while pre-acquiring `ACCESS EXCLUSIVE`
 * table locks immediately after `BEGIN` in deterministic sorted order,
 * preventing `GRANT` -> `CREATE INDEX` AB-BA deadlocks (`40P01`) against
 * concurrent `autovacuum: VACUUM ANALYZE` workers when reapplying `0017`–`0019`.
 */
export async function runPreLockedMigrationsUp(
  options: Pick<MigrationOptions, "databaseUrl" | "dbClient" | "log">,
  lockTables: readonly string[] = REVERSIBLE_0017_0019_TABLES,
): Promise<string[]> {
  return runWithPreLocks(options, lockTables, "runPreLockedMigrationsUp", (lockedClient) =>
    runMigrationsUp({
      ...(options.log ? { log: options.log } : {}),
      dbClient: lockedClient,
    }),
  );
}
