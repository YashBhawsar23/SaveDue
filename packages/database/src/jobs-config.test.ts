import { describe, expect, it } from "vitest";
import { loadTestWorkerDatabaseConfig, loadWorkerDatabaseConfig } from "./config.js";

describe("worker database configuration isolation", () => {
  it("requires explicit DATABASE_WORKER_URL and never falls back to runtime/migration/admin URLs", () => {
    expect(() =>
      loadWorkerDatabaseConfig({
        DATABASE_URL: "postgresql://saved_resources_app:pw@127.0.0.1:55432/saved_resources_dev",
        DATABASE_MIGRATION_URL:
          "postgresql://saved_resources_migrator:pw@127.0.0.1:55432/saved_resources_dev",
        ADMIN_DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:55432/postgres",
      }),
    ).toThrow(/DATABASE_WORKER_URL/);
  });

  it("enforces verified TLS in production and blocks ambiguous query parameters", () => {
    expect(() =>
      loadWorkerDatabaseConfig({
        NODE_ENV: "production",
        DATABASE_WORKER_URL:
          "postgresql://worker_role:pw@db.example.invalid:5432/saved_resources?sslmode=require",
      }),
    ).toThrow(/verify-full/);

    const prod = loadWorkerDatabaseConfig({
      NODE_ENV: "production",
      DATABASE_WORKER_URL:
        "postgresql://worker_role:pw@db.example.invalid:5432/saved_resources?sslmode=verify-full",
    });
    expect(prod.ssl).toEqual({ rejectUnauthorized: true, minVersion: "TLSv1.2" });

    expect(() =>
      loadWorkerDatabaseConfig({
        DATABASE_WORKER_URL:
          "postgresql://saved_resources_worker:pw@127.0.0.1:55432/saved_resources_dev?host=evil.invalid",
      }),
    ).toThrow(/disallowed query parameters/);
  });

  it("rejects cross-environment reuse and role collision in DATABASE_TEST_WORKER_URL", () => {
    const devWorker = "postgresql://saved_resources_worker:pw1@127.0.0.1:55432/saved_resources_dev";
    const devApp = "postgresql://saved_resources_app:pw2@127.0.0.1:55432/saved_resources_dev";
    const testApp =
      "postgresql://saved_resources_test_app:pw3@127.0.0.1:55432/saved_resources_test";
    const testMig =
      "postgresql://saved_resources_test_migrator:pw4@127.0.0.1:55432/saved_resources_test";
    const testWorker =
      "postgresql://saved_resources_test_worker:pw5@127.0.0.1:55432/saved_resources_test";

    expect(() =>
      loadTestWorkerDatabaseConfig(
        {
          DATABASE_TEST_WORKER_URL: devWorker,
          DATABASE_TEST_URL: testApp,
          DATABASE_TEST_MIGRATION_URL: testMig,
        },
        { DATABASE_WORKER_URL: devWorker, DATABASE_URL: devApp },
      ),
    ).toThrow(/must end with "_test"|same effective database/);

    expect(() =>
      loadTestWorkerDatabaseConfig(
        {
          DATABASE_TEST_WORKER_URL: testApp,
          DATABASE_TEST_URL: testApp,
          DATABASE_TEST_MIGRATION_URL: testMig,
        },
        { DATABASE_URL: devApp },
      ),
    ).toThrow(/distinct database roles/);

    const valid = loadTestWorkerDatabaseConfig(
      {
        DATABASE_TEST_WORKER_URL: testWorker,
        DATABASE_TEST_URL: testApp,
        DATABASE_TEST_MIGRATION_URL: testMig,
      },
      { DATABASE_URL: devApp, DATABASE_WORKER_URL: devWorker },
    );
    expect(valid.connectionString).toBe(testWorker);
  });
});
