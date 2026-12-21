import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

export interface TransactionClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

export interface WithTransactionOptions {
  onRollbackError?: (error: unknown) => void;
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
      await client.query("BEGIN");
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
