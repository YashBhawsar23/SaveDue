import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import pg, { type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  DEFAULT_MIGRATIONS_DIR,
  assertSameTestDatabaseTarget,
  checkDatabaseReadiness,
  closeDatabasePool,
  createDatabasePool,
  getMigrationStatus,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withTransaction,
} from "./index.js";

// FIX-02 & FIX-05: Integration tests load ONLY `.env.test` and never fall back
// to development `.env` or `.env.migrate`.
loadScopedEnvFile(".env.test");

const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};

const testConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testConfig.connectionString, testMigrationUrl);

const expectedTestTarget = parseEffectiveConnectionTarget(testConfig.connectionString);
const expectedMigTarget = parseEffectiveConnectionTarget(testMigrationUrl);

let appPool: Pool;
let migPool: Pool;
const dbGuard = createVerifiedTestDbGuard();
const tempDirs: string[] = [];

beforeAll(async () => {
  // Fail closed: verify actual connected database and role identities BEFORE any mutation.
  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testConfig, { applicationName: "saved-resources-test-app" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-test-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
    keepMigrationPool: true,
  });
  appPool = acquired.runtimePool;
  migPool = acquired.migrationPool!;

  await runMigrationsUp({ databaseUrl: testMigrationUrl });
});

afterAll(async () => {
  await dbGuard.cleanup();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PostgreSQL connectivity, pooling & timeouts", () => {
  it("connects, executes lightweight query, and reuses pooled connections", async () => {
    const first = await appPool.query<{ pid: number; one: number }>(
      "SELECT pg_backend_pid() AS pid, 1 AS one",
    );
    expect(first.rows[0]?.one).toBe(1);

    const second = await appPool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    expect(second.rows[0]?.pid).toBe(first.rows[0]?.pid);
  });

  it("rejects invalid credentials cleanly without leaking password", async () => {
    const parsed = new URL(testConfig.connectionString);
    parsed.password = "SYNTHETIC_WRONG_PASSWORD_888";

    const badPool = createDatabasePool({
      ...testConfig,
      connectionString: parsed.toString(),
      connectTimeoutMs: 1500,
    });
    try {
      const readiness = await checkDatabaseReadiness(badPool, { timeoutMs: 1500 });
      expect(readiness).toEqual({ ready: false, reason: "connection_failed" });
    } finally {
      await closeDatabasePool(badPool);
    }
  });

  it("enforces server-side statement timeout and keeps pool usable afterwards", async () => {
    await expect(
      withTransaction(appPool, async (tx) => {
        await tx.query("SET LOCAL statement_timeout = 100");
        await tx.query("SELECT pg_sleep(1)");
      }),
    ).rejects.toMatchObject({ code: "57014" });

    // Pool remains completely healthy after statement timeout.
    const check = await appPool.query<{ ok: number }>("SELECT 1 AS ok");
    expect(check.rows[0]?.ok).toBe(1);
  });

  it("closes pools idempotently", async () => {
    const disposable = createDatabasePool(testConfig, { applicationName: "sr-close-test" });
    await disposable.query("SELECT 1");
    await Promise.all([closeDatabasePool(disposable), closeDatabasePool(disposable)]);
  });
});

describe("transactions (real PostgreSQL)", () => {
  const txTable = "app._stage02_tx_fixture";

  beforeAll(async () => {
    await migPool.query(
      `CREATE TABLE IF NOT EXISTS ${txTable} (id integer PRIMARY KEY, label text NOT NULL)`,
    );
    await migPool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${txTable} TO "${expectedTestTarget.username}"`,
    );
    await migPool.query(`DELETE FROM ${txTable}`);
  });

  afterAll(async () => {
    if (dbGuard.isVerified() && migPool) {
      await migPool.query(`DROP TABLE IF EXISTS ${txTable}`);
    }
  });

  it("commits on success, rolls back on error, blocks post-release usage, and recovers", async () => {
    await withTransaction(appPool, async (tx) => {
      await tx.query(`INSERT INTO ${txTable} (id, label) VALUES ($1, $2)`, [1, "committed"]);
    });

    let leakedClient: { query: (sql: string) => Promise<unknown> } | undefined;
    await expect(
      withTransaction(appPool, async (tx) => {
        leakedClient = tx;
        await tx.query(`INSERT INTO ${txTable} (id, label) VALUES ($1, $2)`, [2, "rolled-back"]);
        throw new Error("deliberate rollback");
      }),
    ).rejects.toThrow("deliberate rollback");

    expect(leakedClient).toBeDefined();
    await expect(leakedClient!.query("SELECT 1")).rejects.toThrow(/already been released/);

    const rows = await withTransaction(appPool, async (tx) => {
      const res = await tx.query<{ id: number; label: string }>(
        `SELECT id, label FROM ${txTable} ORDER BY id`,
      );
      return res.rows;
    });
    expect(rows).toEqual([{ id: 1, label: "committed" }]);
  });
});

describe("FIX-01 protected metadata & least-privilege runtime role enforcement", () => {
  const ungrantedTable = "app._stage02_ungranted_fixture";

  beforeAll(async () => {
    await migPool.query(`CREATE TABLE IF NOT EXISTS ${ungrantedTable} (id integer PRIMARY KEY)`);
  });

  afterAll(async () => {
    if (dbGuard.isVerified() && migPool) {
      await migPool.query(`DROP TABLE IF EXISTS ${ungrantedTable}`);
    }
  });

  it("denies default DML on newly created tables unless explicitly granted", async () => {
    await expect(appPool.query(`SELECT * FROM ${ungrantedTable}`)).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      appPool.query(`INSERT INTO ${ungrantedTable} (id) VALUES (1)`),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("denies SELECT/INSERT/UPDATE/DELETE on app.pgmigrations to runtime role", async () => {
    // Confirm migration role itself CAN read migration metadata.
    const migRows = await migPool.query<{ name: string }>(
      "SELECT name FROM app.pgmigrations ORDER BY name ASC",
    );
    expect(migRows.rows.map((r) => r.name)).toContain("0001_foundation_schema");
    expect(migRows.rows.map((r) => r.name)).toContain("0002_protect_foundation_metadata");

    // Runtime role has zero privileges on app.pgmigrations.
    await expect(appPool.query("SELECT * FROM app.pgmigrations")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      appPool.query("INSERT INTO app.pgmigrations (name, run_on) VALUES ('evil', now())"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      appPool.query("UPDATE app.pgmigrations SET name = 'evil' WHERE false"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("DELETE FROM app.pgmigrations WHERE false")).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("allows SELECT only on app.foundation_metadata and denies DML and DDL", async () => {
    const allowed = await appPool.query<{ stage_version: string }>(
      "SELECT stage_version FROM app.foundation_metadata WHERE id = 1",
    );
    expect(allowed.rows[0]?.stage_version).toBe("stage-08");

    await expect(
      appPool.query("INSERT INTO app.foundation_metadata (id, stage_version) VALUES (2, 'evil')"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      appPool.query("UPDATE app.foundation_metadata SET stage_version = 'evil' WHERE id = 1"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      appPool.query("DELETE FROM app.foundation_metadata WHERE id = 1"),
    ).rejects.toMatchObject({ code: "42501" });

    // Existing DDL denials
    await expect(appPool.query("CREATE TABLE app._forbidden (id int)")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(appPool.query("DROP TABLE app.foundation_metadata")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      appPool.query("ALTER TABLE app.foundation_metadata ADD COLUMN evil text"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("CREATE ROLE _evil_role")).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("CREATE DATABASE _evil_db")).rejects.toMatchObject({
      code: "42501",
    });
  });
});

describe("versioned migrations & advisory-locked concurrency", () => {
  it("reports up-to-date status (including 0002) and runs idempotently", async () => {
    const reapplied = await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(reapplied).toEqual([]);

    const status = await getMigrationStatus({ databaseUrl: testMigrationUrl });
    expect(status.applied).toContain("0001_foundation_schema");
    expect(status.applied).toContain("0002_protect_foundation_metadata");
    expect(status.pending).toEqual([]);
  });

  it("applies, detects missing, handles failures transactionally, protects concurrency, and rolls back cleanly on a disposable schema", async () => {
    const schema = `_stage02_mig_test_${Date.now()}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-mig-"));
    tempDirs.push(dir);

    const mig1 = path.join(dir, "0001_create_probe.sql");
    fs.writeFileSync(
      mig1,
      "-- Up Migration\nCREATE TABLE probe (id int PRIMARY KEY);\n-- Down Migration\nDROP TABLE IF EXISTS probe;\n",
    );

    const migClient = new pg.Client({ connectionString: testMigrationUrl });
    await migClient.connect();
    try {
      const initial = await getMigrationStatus({
        databaseUrl: testMigrationUrl,
        migrationsDir: dir,
        schema,
      });
      expect(initial.applied).toEqual([]);
      expect(initial.pending).toEqual(["0001_create_probe"]);

      const [runA, runB] = await Promise.allSettled([
        runMigrationsUp({ databaseUrl: testMigrationUrl, migrationsDir: dir, schema }),
        runMigrationsUp({ databaseUrl: testMigrationUrl, migrationsDir: dir, schema }),
      ]);
      const fulfilled = [runA, runB].filter((r) => r.status === "fulfilled");
      const rejected = [runA, runB].filter((r) => r.status === "rejected");
      expect(fulfilled.length).toBeGreaterThanOrEqual(1);
      for (const rej of rejected) {
        expect(String(rej.reason)).toMatch(/Another migration is already running/i);
      }
      expect(fulfilled.flatMap((r) => r.value)).toEqual(["0001_create_probe"]);

      const mig2 = path.join(dir, "0002_fail_probe.sql");
      fs.writeFileSync(
        mig2,
        "-- Up Migration\nCREATE TABLE should_rollback (id int);\nINVALID SQL SYNTAX;\n-- Down Migration\nDROP TABLE IF EXISTS should_rollback;\n",
      );
      await expect(
        runMigrationsUp({ databaseUrl: testMigrationUrl, migrationsDir: dir, schema }),
      ).rejects.toThrow();

      const afterFail = await getMigrationStatus({
        databaseUrl: testMigrationUrl,
        migrationsDir: dir,
        schema,
      });
      expect(afterFail.applied).toEqual(["0001_create_probe"]);
      expect(afterFail.pending).toEqual(["0002_fail_probe"]);

      fs.rmSync(mig2);
      const reverted = await runMigrationsDown(
        { databaseUrl: testMigrationUrl, migrationsDir: dir, schema },
        1,
      );
      expect(reverted).toEqual(["0001_create_probe"]);
    } finally {
      await migClient.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await migClient.end();
    }
  });

  it("readiness returns ready on migrated database and migrations_missing when version mismatches", async () => {
    expect(await checkDatabaseReadiness(appPool)).toEqual({ ready: true });
    expect(
      await checkDatabaseReadiness(appPool, { requiredStageVersion: "stage-999-missing" }),
    ).toEqual({ ready: false, reason: "migrations_missing" });
  });

  it("repeated readiness timeouts on a saturated single-connection pool do not accumulate acquisitions (FIX-R2-01)", async () => {
    const satPool = createDatabasePool(
      { ...testConfig, poolMax: 1, connectTimeoutMs: 500 },
      { applicationName: "saved-resources-sat-test" },
    );
    let holder: pg.PoolClient | undefined;
    try {
      holder = await satPool.connect();

      const originalConnect = satPool.connect.bind(satPool);
      let connectCalls = 0;
      satPool.connect = ((...args: Parameters<typeof originalConnect>) => {
        connectCalls++;
        return originalConnect(...args);
      }) as typeof satPool.connect;

      for (let i = 0; i < 4; i++) {
        const res = await checkDatabaseReadiness(satPool, { timeoutMs: 50 });
        expect(res).toEqual({ ready: false, reason: "timeout" });
      }

      // Single-flight kept pending acquisition count strictly at 1!
      expect(connectCalls).toBe(1);

      // Release held connection; wait for abandoned probe to release cleanly, then recover.
      holder.release();
      holder = undefined;

      await new Promise((resolve) => setTimeout(resolve, 100));
      const recovered = await checkDatabaseReadiness(satPool, { timeoutMs: 2000 });
      expect(recovered).toEqual({ ready: true });
    } finally {
      holder?.release();
      await closeDatabasePool(satPool);
    }
  });
});

it("clean schema, populated upgrade, inverse and reapplication in disposable transaction", async () => {
  const client = await migPool.connect();
  const schema = "stage5_" + Date.now();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA " + schema);
    const sql = fs
      .readdirSync(DEFAULT_MIGRATIONS_DIR)
      .filter((n) => /^000[1-5]_.*\.sql$/.test(n))
      .sort()
      .map((n) =>
        fs
          .readFileSync(path.join(DEFAULT_MIGRATIONS_DIR, n), "utf8")
          .replace(/\bapp\.(?!current_user_id)/g, schema + ".")
          .replace("IF NOT EXISTS app;", "IF NOT EXISTS " + schema + ";")
          .split("-- Down Migration"),
      );
    expect(sql).toHaveLength(5);
    for (const [up] of sql.slice(0, 4)) await client.query(up!);
    await client.query(`SELECT set_config('app.current_user_id','owner',true);
 INSERT INTO ${schema}.users(id,name,email) VALUES ('owner','Owner','owner@example.invalid');
 INSERT INTO ${schema}.resources(id,user_id,original_url,normalised_url,version) VALUES(gen_random_uuid(),'owner','https://example.org','https://example.org/',7)`);
    const read = async () => (await client.query(`SELECT * FROM ${schema}.resources`)).rows;
    const before = await read();
    const [up, down] = sql[4]!;
    for (let i = 0; i < 2; i++) {
      await client.query(up!);
      expect(await read()).toEqual([{ ...before[0], category_id: null }]);
      expect(
        (await client.query("SELECT stage_version FROM " + schema + ".foundation_metadata"))
          .rows[0],
      ).toEqual({ stage_version: "stage-05" });
      await client.query(
        `INSERT INTO ${schema}.personal_notes SELECT user_id,id,'discard' FROM ${schema}.resources`,
      );
      await client.query(down!);
      expect(await read()).toEqual(before);
    }
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
