import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import pg, { type Pool } from "pg";
import { validateProductionDatabaseUrl, type DatabaseRuntimeConfig } from "./config.js";
import { awaitPendingReadinessChecks } from "./health.js";

export type SafePoolErrorHandler = (meta: ReturnType<typeof toSafeErrorMeta>) => void;

export interface CreatePoolOptions {
  applicationName?: string;
  onIdleError?: SafePoolErrorHandler;
  /** Enforces explicit TLS certificate & hostname verification (auto-enabled when NODE_ENV=production). */
  requireVerifiedTls?: boolean;
}

/**
 * Creates a single bounded PostgreSQL connection pool with explicit timeouts
 * and a sanitised idle-client error listener (prevents unhandled error events
 * without leaking connection strings or raw database error messages).
 */
export function createDatabasePool(
  config: DatabaseRuntimeConfig,
  options: CreatePoolOptions = {},
): Pool {
  const enforceTls = options.requireVerifiedTls ?? process.env.NODE_ENV === "production";
  const sslConfig = enforceTls ? validateProductionDatabaseUrl(config.connectionString) : undefined;

  const pool = new pg.Pool({
    connectionString: config.connectionString,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    query_timeout: config.queryTimeoutMs,
    statement_timeout: config.queryTimeoutMs,
    application_name: options.applicationName ?? "saved-resources",
    allowExitOnIdle: false,
    ...(sslConfig ? { ssl: sslConfig } : {}),
  });

  pool.on("error", (error) => {
    const safeMeta = toSafeErrorMeta(error);
    if (options.onIdleError) {
      options.onIdleError(safeMeta);
    }
  });

  return pool;
}

const poolClosePromises = new WeakMap<Pool, Promise<void>>();

/**
 * Closes a PostgreSQL pool idempotently after briefly waiting for any
 * abandoned readiness check cleanup to settle. Repeated or concurrent calls
 * share the same shutdown promise.
 */
export function closeDatabasePool(pool: Pool): Promise<void> {
  const existing = poolClosePromises.get(pool);
  if (existing) {
    return existing;
  }

  const closePromise = (async () => {
    await awaitPendingReadinessChecks(pool, 1500);
    await pool.end();
  })();

  poolClosePromises.set(pool, closePromise);
  return closePromise;
}
