import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

export interface TransactionClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

export type TransactionIsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

export interface WithTransactionOptions {
  onRollbackError?: (error: unknown) => void;
  /** Optional PostgreSQL transaction isolation level (allow-listed). */
  isolationLevel?: TransactionIsolationLevel;
  /** Optional PostgreSQL READ ONLY transaction mode. */
  readOnly?: boolean;
}

function buildBeginSql(options: WithTransactionOptions): string {
  const parts = ["BEGIN"];
  if (options.isolationLevel === "READ COMMITTED") {
    parts.push("ISOLATION LEVEL READ COMMITTED");
  } else if (options.isolationLevel === "REPEATABLE READ") {
    parts.push("ISOLATION LEVEL REPEATABLE READ");
  } else if (options.isolationLevel === "SERIALIZABLE") {
    parts.push("ISOLATION LEVEL SERIALIZABLE");
  } else if (options.isolationLevel !== undefined) {
    throw new Error("Unsupported transaction isolation level.");
  }
  if (options.readOnly === true) {
    parts.push("READ ONLY");
  }
  return parts.join(" ");
}

/**
 * Executes a callback inside a PostgreSQL transaction (`BEGIN` -> callback -> `COMMIT`).
 * - Rolls back automatically on failure.
 * - Destroys the client (`release(true)`) whenever `BEGIN`, `COMMIT`, or `ROLLBACK`
 *   fails so uncertain transaction state never returns to the pool.
 * - Healthy clients whose rollback succeeded are released normally.
 * - Every acquired client is released or destroyed exactly once.
 * - Original transaction errors are preserved even if rollback or the diagnostic
 *   callback throws.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: TransactionClient) => Promise<T>,
  options: WithTransactionOptions = {},
): Promise<T> {
  const client: PoolClient = await pool.connect();
  let released = false;
  let destroyClient = false;
  let transactionStarted = false;
  let commitAttempted = false;

  const wrappedClient: TransactionClient = {
    query<R extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: readonly unknown[],
    ): Promise<QueryResult<R>> {
      if (released) {
        return Promise.reject(
          new Error("Cannot execute query: transaction client has already been released."),
        );
      }
      if (values !== undefined) {
        return client.query<R>(text, [...values]);
      }
      return client.query<R>(text);
    },
  };

  try {
    try {
      await client.query(buildBeginSql(options));
      transactionStarted = true;
    } catch (beginError) {
      destroyClient = true;
      throw beginError;
    }

    const result = await fn(wrappedClient);

    try {
      commitAttempted = true;
      await client.query("COMMIT");
    } catch (commitError) {
      // A failed COMMIT leaves transaction/connection state uncertain.
      destroyClient = true;
      throw commitError;
    }

    return result;
  } catch (error) {
    if (transactionStarted && !commitAttempted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        destroyClient = true;
        try {
          options.onRollbackError?.(rollbackError);
        } catch {
          // Diagnostic callback must never mask the original error or prevent cleanup.
        }
      }
    } else if (commitAttempted) {
      destroyClient = true;
    }
    throw error;
  } finally {
    if (!released) {
      released = true;
      client.release(destroyClient ? true : undefined);
    }
  }
}

/**
 * Executes a callback inside a PostgreSQL transaction scoped to a single
 * authenticated user via transaction-local `set_config('app.current_user_id', $1, true)`.
 *
 * - Strictly parameterised (zero SQL string interpolation).
 * - Cleared automatically on `COMMIT` or `ROLLBACK` so pooled connections never
 *   leak identity context across requests.
 * - Note: transaction-local RLS protects against accidental unscoped queries;
 *   it is defence-in-depth alongside explicit `WHERE user_id = $1` filters and
 *   not a substitute for preventing arbitrary SQL execution as the runtime role.
 */
export async function withUserTransaction<T>(
  pool: Pool,
  userId: string,
  fn: (client: TransactionClient) => Promise<T>,
  options: WithTransactionOptions = {},
): Promise<T> {
  if (typeof userId !== "string" || userId.trim().length === 0) {
    throw new Error("Authenticated userId is required for user-scoped database transaction.");
  }
  return withTransaction(
    pool,
    async (tx) => {
      await tx.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
      return fn(tx);
    },
    options,
  );
}
