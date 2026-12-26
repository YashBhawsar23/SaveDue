import fs from "node:fs";
import path from "node:path";
import { closeDatabasePool, verifyConnectedDatabaseIdentity } from "@saved-resources/database";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";

interface IdentityRow {
  db: string;
  role: string;
  rolsuper: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolbypassrls: boolean;
}

const EXPECTED_RUNTIME = { database: "saved_resources_test", username: "saved_resources_test_app" };
const EXPECTED_MIG = {
  database: "saved_resources_test",
  username: "saved_resources_test_migrator",
};

const VALID_APP: IdentityRow = {
  db: EXPECTED_RUNTIME.database,
  role: EXPECTED_RUNTIME.username,
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolbypassrls: false,
};

const VALID_MIG: IdentityRow = {
  db: EXPECTED_MIG.database,
  role: EXPECTED_MIG.username,
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolbypassrls: false,
};

function makeFakePool(identity: IdentityRow) {
  const executedSql: string[] = [];
  const end = vi.fn(async () => {});
  const query = vi.fn(async (sql: string) => {
    executedSql.push(sql);
    if (sql.includes("current_database()")) {
      return { rows: [identity] };
    }
    return { rows: [] };
  });
  return { pool: { query, end } as unknown as Pool, executedSql, end };
}

describe("FIX-S5R2-01 & FIX-S5R2-02 shared fail-closed test database guard", () => {
  it("permits cleanup only after both runtime and migration identities pass and makes repeated cleanup idempotent", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool(VALID_APP);
    const mig = makeFakePool(VALID_MIG);
    const closeResources = vi.fn(async () => {});
    const destructiveCleanup = vi.fn(async () => {
      await app.pool.query("DELETE FROM app.users");
    });

    await guard.verifyAndAcquire({
      createRuntimePool: () => app.pool,
      createMigrationPool: () => mig.pool,
      expectedRuntime: EXPECTED_RUNTIME,
      expectedMigration: EXPECTED_MIG,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });

    expect(guard.isVerified()).toBe(true);
    expect(() => guard.assertVerified()).not.toThrow();
    expect(mig.end).toHaveBeenCalledTimes(1);
    expect(app.end).not.toHaveBeenCalled();

    // First cleanup executes closeResources, destructiveCleanup, and closes runtime pool once.
    await guard.cleanup({ closeResources, destructiveCleanup });
    expect(closeResources).toHaveBeenCalledTimes(1);
    expect(destructiveCleanup).toHaveBeenCalledTimes(1);
    expect(app.executedSql.some((s) => /^DELETE\b/i.test(s))).toBe(true);
    expect(app.end).toHaveBeenCalledTimes(1);
    expect(mig.end).toHaveBeenCalledTimes(1);

    // Repeated cleanup does not duplicate pool disposal, resource shutdown, or DELETE SQL.
    await guard.cleanup({ closeResources, destructiveCleanup });
    expect(closeResources).toHaveBeenCalledTimes(1);
    expect(destructiveCleanup).toHaveBeenCalledTimes(1);
    expect(app.end).toHaveBeenCalledTimes(1);
    expect(mig.end).toHaveBeenCalledTimes(1);
  });

  it("skips destructive cleanup, preserves error, and releases pools & resources on runtime identity mismatch", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool({ ...VALID_APP, db: "saved_resources_dev" });
    const mig = makeFakePool(VALID_MIG);
    const closeResources = vi.fn(async () => {});
    const destructiveCleanup = vi.fn(async () => {
      await app.pool.query("DELETE FROM app.users");
    });

    await expect(
      guard.verifyAndAcquire({
        createRuntimePool: () => app.pool,
        createMigrationPool: () => mig.pool,
        expectedRuntime: EXPECTED_RUNTIME,
        expectedMigration: EXPECTED_MIG,
        verifyIdentity: verifyConnectedDatabaseIdentity,
        closePool: closeDatabasePool,
      }),
    ).rejects.toThrow(/database identity mismatch/i);

    expect(guard.isVerified()).toBe(false);
    expect(() => guard.assertVerified()).toThrow(/not verified/i);

    await guard.cleanup({ closeResources, destructiveCleanup });
    expect(closeResources).toHaveBeenCalledTimes(1);
    expect(destructiveCleanup).not.toHaveBeenCalled();
    expect(app.executedSql.some((s) => /^(DELETE|TRUNCATE|DROP)\b/i.test(s))).toBe(false);
    expect(mig.executedSql.some((s) => /^(DELETE|TRUNCATE|DROP)\b/i.test(s))).toBe(false);
    expect(app.end).toHaveBeenCalledTimes(1);
    expect(mig.end).toHaveBeenCalledTimes(1);
  });

  it("skips destructive cleanup and closes both pools on migration identity mismatch", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool(VALID_APP);
    const mig = makeFakePool({ ...VALID_MIG, role: "saved_resources_migrator" });
    const destructiveCleanup = vi.fn(async () => {});

    await expect(
      guard.verifyAndAcquire({
        createRuntimePool: () => app.pool,
        createMigrationPool: () => mig.pool,
        expectedRuntime: EXPECTED_RUNTIME,
        expectedMigration: EXPECTED_MIG,
        verifyIdentity: verifyConnectedDatabaseIdentity,
        closePool: closeDatabasePool,
      }),
    ).rejects.toThrow(/role identity mismatch/i);

    await guard.cleanup({ destructiveCleanup });
    expect(guard.isVerified()).toBe(false);
    expect(destructiveCleanup).not.toHaveBeenCalled();
    expect(app.end).toHaveBeenCalledTimes(1);
    expect(mig.end).toHaveBeenCalledTimes(1);
  });

  it("skips destructive cleanup when either role has unexpected elevated privileges", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool({ ...VALID_APP, rolbypassrls: true });
    const mig = makeFakePool(VALID_MIG);
    const destructiveCleanup = vi.fn(async () => {});

    await expect(
      guard.verifyAndAcquire({
        createRuntimePool: () => app.pool,
        createMigrationPool: () => mig.pool,
        expectedRuntime: EXPECTED_RUNTIME,
        expectedMigration: EXPECTED_MIG,
        verifyIdentity: verifyConnectedDatabaseIdentity,
        closePool: closeDatabasePool,
      }),
    ).rejects.toThrow(/elevated PostgreSQL privileges/i);

    await guard.cleanup({ destructiveCleanup });
    expect(guard.isVerified()).toBe(false);
    expect(destructiveCleanup).not.toHaveBeenCalled();
    expect(app.end).toHaveBeenCalledTimes(1);
    expect(mig.end).toHaveBeenCalledTimes(1);
  });

  it("closes already-acquired runtime pool and skips cleanup when partial setup fails", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool(VALID_APP);
    const closeResources = vi.fn(async () => {});
    const destructiveCleanup = vi.fn(async () => {});

    await expect(
      guard.verifyAndAcquire({
        createRuntimePool: () => app.pool,
        createMigrationPool: () => {
          throw new Error("migPool init failed");
        },
        expectedRuntime: EXPECTED_RUNTIME,
        expectedMigration: EXPECTED_MIG,
        verifyIdentity: verifyConnectedDatabaseIdentity,
        closePool: closeDatabasePool,
      }),
    ).rejects.toThrow("migPool init failed");

    await guard.cleanup({ closeResources, destructiveCleanup });
    expect(guard.isVerified()).toBe(false);
    expect(closeResources).toHaveBeenCalledTimes(1);
    expect(destructiveCleanup).not.toHaveBeenCalled();
    expect(app.executedSql.some((s) => /^(DELETE|TRUNCATE|DROP)\b/i.test(s))).toBe(false);
    expect(app.end).toHaveBeenCalledTimes(1);
  });

  it("keeps migration pool open until cleanup when keepMigrationPool is enabled and disposes both once", async () => {
    const guard = createVerifiedTestDbGuard();
    const app = makeFakePool(VALID_APP);
    const mig = makeFakePool(VALID_MIG);

    const acquired = await guard.verifyAndAcquire({
      createRuntimePool: () => app.pool,
      createMigrationPool: () => mig.pool,
      expectedRuntime: EXPECTED_RUNTIME,
      expectedMigration: EXPECTED_MIG,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    expect(acquired.migrationPool).toBe(mig.pool);
    expect(mig.end).not.toHaveBeenCalled();
    expect(app.end).not.toHaveBeenCalled();

    await guard.cleanup();
    await guard.cleanup();
    expect(mig.end).toHaveBeenCalledTimes(1);
    expect(app.end).toHaveBeenCalledTimes(1);
  });

  it("is wired into every real PostgreSQL integration suite and the Playwright E2E suite", () => {
    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    const suites = [
      "apps/api/src/auth.integration.test.ts",
      "apps/api/src/stage03r.integration.test.ts",
      "apps/api/src/stage03r2.integration.test.ts",
      "apps/api/src/resources.integration.test.ts",
      "apps/api/src/organisation.integration.test.ts",
      "apps/api/src/intelligence.integration.test.ts",
      "apps/api/src/stage17.integration.test.ts",
      "apps/api/src/owner.integration.test.ts",
      "packages/database/src/database.integration.test.ts",
      "scripts/eval-retrieval.mjs",
      "tests/e2e/auth.spec.ts",
      "tests/e2e/stage16.spec.ts",
      "tests/e2e/stage17r.spec.ts",
      "tests/e2e/stage17-1.spec.ts",
    ];
    for (const rel of suites) {
      const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      expect(content, `${rel} must import createVerifiedTestDbGuard`).toContain(
        "createVerifiedTestDbGuard",
      );
      expect(content, `${rel} must call verifyAndAcquire`).toContain("verifyAndAcquire(");
      expect(content, `${rel} must call cleanup`).toContain("cleanup(");
    }
  });
});
