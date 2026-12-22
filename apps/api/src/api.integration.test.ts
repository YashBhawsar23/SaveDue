import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

// Load ONLY `.env.test` and never fall back to dev migration credentials.
loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};

const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedTestTarget = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMigTarget = parseEffectiveConnectionTarget(testMigrationUrl);

let pool: Pool;
let app: FastifyInstance;

beforeAll(async () => {
  pool = createDatabasePool(testDbConfig, { applicationName: "saved-resources-api-int" });
  const migPool = createDatabasePool(
    { ...testDbConfig, connectionString: testMigrationUrl },
    { applicationName: "saved-resources-api-int-mig" },
  );
  try {
    await verifyConnectedDatabaseIdentity(pool, {
      expectedDatabase: expectedTestTarget.database,
      expectedRole: expectedTestTarget.username,
      requireRestricted: true,
    });
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMigTarget.database,
      expectedRole: expectedMigTarget.username,
      requireRestricted: true,
    });
  } finally {
    await closeDatabasePool(migPool);
  }

  await runMigrationsUp({ databaseUrl: testMigrationUrl });
  app = await buildApp(loadApiConfig({ NODE_ENV: "test", LOG_LEVEL: "silent" }), {
    logger: false,
    databasePool: pool,
    readinessTimeoutMs: testDbConfig.readinessTimeoutMs,
  });
});

afterAll(async () => {
  await app?.close();
  if (pool) {
    await closeDatabasePool(pool);
  }
});

describe("API + real PostgreSQL integration", () => {
  it("returns 200 for /health and /ready against live PostgreSQL", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "ok", service: "api" });

    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: "ready", service: "api" });
  });

  it("handles concurrent /ready requests cleanly", async () => {
    const responses = await Promise.all([
      app.inject({ method: "GET", url: "/ready" }),
      app.inject({ method: "GET", url: "/ready" }),
      app.inject({ method: "GET", url: "/ready" }),
    ]);
    for (const res of responses) {
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: "ready", service: "api" });
    }
  });

  it("returns 503 on /ready when database connection fails and recovers with healthy pool", async () => {
    const brokenUrl = new URL(testDbConfig.connectionString);
    brokenUrl.password = "WRONG_SECRET_PASSWORD_123";
    const brokenPool = createDatabasePool({
      ...testDbConfig,
      connectionString: brokenUrl.toString(),
      connectTimeoutMs: 1000,
    });
    const brokenApp = await buildApp(
      {
        ...loadApiConfig({ NODE_ENV: "test", LOG_LEVEL: "silent" }),
        NODE_ENV: "production",
        API_DOCS_ENABLED: false,
      },
      {
        logger: false,
        databasePool: brokenPool,
        readinessTimeoutMs: 1000,
      },
    );

    try {
      const health = await brokenApp.inject({ method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);

      const ready = await brokenApp.inject({ method: "GET", url: "/ready" });
      expect(ready.statusCode).toBe(503);
      expect(ready.json()).toEqual({ status: "not_ready", service: "api" });
      expect(ready.body).not.toContain("WRONG_SECRET_PASSWORD_123");
      expect(ready.body).not.toContain("postgresql://");
    } finally {
      await brokenApp.close();
      await closeDatabasePool(brokenPool);
    }

    const recovered = await app.inject({ method: "GET", url: "/ready" });
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toEqual({ status: "ready", service: "api" });
  });
});
