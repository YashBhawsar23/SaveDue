import {
  closeDatabasePool,
  createDatabasePool,
  loadDatabaseRuntimeConfig,
  loadOwnerDatabaseConfig,
  parseEffectiveConnectionTarget,
  verifyOwnerDatabaseConnection,
  type DatabaseRuntimeConfig,
  type ExpectedOwnerDatabaseIdentity,
} from "@saved-resources/database";
import { loadRootEnv } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

async function start(): Promise<void> {
  // Never auto-load local `.env` files in production; production credentials
  // must be injected explicitly via the runtime environment / secret manager.
  if (process.env.NODE_ENV !== "production") {
    loadRootEnv();
  }
  const config = loadApiConfig();

  let dbConfig: DatabaseRuntimeConfig | undefined;
  let databasePool: Pool | undefined;
  let ownerPool: Pool | undefined;
  let expectedOwnerIdentity: ExpectedOwnerDatabaseIdentity | undefined;
  let app: FastifyInstance | undefined;

  try {
    if (process.env.DATABASE_URL?.trim() || config.NODE_ENV === "production") {
      dbConfig = loadDatabaseRuntimeConfig();
      databasePool = createDatabasePool(dbConfig, {
        applicationName: "saved-resources-api",
        onIdleError: (meta) => {
          app?.log.error(meta, "Unexpected idle PostgreSQL client error");
        },
      });
    }

    if (databasePool && !config.BETTER_AUTH_SECRET) {
      throw new Error(
        "Invalid API configuration: BETTER_AUTH_SECRET: Required when DATABASE_URL is configured (minimum 32 characters)",
      );
    }

    if (config.OWNER_ADMIN_ENABLED) {
      if (!databasePool || !dbConfig) {
        throw new Error(
          "Invalid DATABASE_OWNER_URL configuration: DATABASE_URL is required when OWNER_ADMIN_ENABLED=true.",
        );
      }
      const ownerDbConfig = loadOwnerDatabaseConfig();
      const ownerTarget = parseEffectiveConnectionTarget(ownerDbConfig.connectionString);
      expectedOwnerIdentity = {
        expectedDatabase: ownerTarget.database,
        expectedRole: ownerTarget.username,
      };
      ownerPool = createDatabasePool(ownerDbConfig, {
        applicationName: "saved-resources-owner",
        onIdleError: (meta) => {
          app?.log.error(meta, "Unexpected idle owner PostgreSQL client error");
        },
      });
      // Fail closed at startup if the connected owner role fails identity or least-privilege checks.
      const startupClient = await ownerPool.connect();
      try {
        await verifyOwnerDatabaseConnection(startupClient, expectedOwnerIdentity);
      } finally {
        startupClient.release();
      }
    }

    app = await buildApp(config, {
      ...(databasePool ? { databasePool } : {}),
      ...(ownerPool ? { ownerPool } : {}),
      ...(expectedOwnerIdentity ? { expectedOwnerIdentity } : {}),
      ...(dbConfig ? { readinessTimeoutMs: dbConfig.readinessTimeoutMs } : {}),
    });

    if (!databasePool) {
      app.log.warn(
        { databaseConfigured: false },
        "DATABASE_URL is not configured; /ready will return 503 until PostgreSQL is configured",
      );
    }

    const onSigInt = () => void shutdown("SIGINT");
    const onSigTerm = () => void shutdown("SIGTERM");

    let isClosing = false;
    const shutdown = async (signal: string) => {
      if (isClosing) {
        return;
      }
      isClosing = true;
      process.off("SIGINT", onSigInt);
      process.off("SIGTERM", onSigTerm);
      app?.log.info({ signal }, "Shutting down API server");
      let exitCode = 0;
      try {
        await app?.close();
      } catch (error) {
        app?.log.error(toSafeErrorMeta(error), "Error during API server shutdown");
        exitCode = 1;
      }
      if (ownerPool) {
        try {
          await closeDatabasePool(ownerPool);
        } catch (error) {
          app?.log.error(toSafeErrorMeta(error), "Error closing owner PostgreSQL connection pool");
          exitCode = 1;
        }
      }
      if (databasePool) {
        try {
          await closeDatabasePool(databasePool);
        } catch (error) {
          app?.log.error(toSafeErrorMeta(error), "Error closing PostgreSQL connection pool");
          exitCode = 1;
        }
      }
      process.exitCode = exitCode;
    };

    process.on("SIGINT", onSigInt);
    process.on("SIGTERM", onSigTerm);

    await app.listen({
      host: config.API_HOST,
      port: config.API_PORT,
    });
  } catch (error) {
    // Ensure partial startup cleans up HTTP server and both database pools.
    if (app) {
      try {
        await app.close();
      } catch {
        // Original error takes precedence.
      }
    }
    if (ownerPool) {
      try {
        await closeDatabasePool(ownerPool);
      } catch {
        // Original error takes precedence.
      }
    }
    if (databasePool) {
      try {
        await closeDatabasePool(databasePool);
      } catch {
        // Original error takes precedence.
      }
    }
    throw error;
  }
}

start().catch((error: unknown) => {
  const isConfigError =
    error instanceof Error &&
    (error.message.startsWith("Invalid API configuration:") ||
      error.message.startsWith("Invalid DATABASE_URL configuration:") ||
      error.message.startsWith("Invalid DATABASE_OWNER_URL configuration:") ||
      error.message.startsWith("Invalid database pool configuration:") ||
      error.name === "OwnerDatabaseIdentityError");
  console.error(
    JSON.stringify({
      level: "fatal",
      service: "api",
      msg: "API failed to start",
      ...(isConfigError ? { error: error.message } : toSafeErrorMeta(error)),
    }),
  );
  process.exit(1);
});
