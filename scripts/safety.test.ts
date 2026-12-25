import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runBootstrap,
  validateAdminBootstrapTarget,
  verifyAdminClusterIdentity,
} from "./db-bootstrap-roles.mjs";
import { resolveMigrationTarget, runMigrateCommand } from "./db-migrate.mjs";
import {
  PROJECT_PG_CONF_MARKER,
  classifyPgCtlStatus,
  performGuardedReset,
  validateLocalPgPort,
  validateResetTarget,
  verifyClusterOwnership,
} from "./pg-local.mjs";

const tempDirs: string[] = [];

function createDisposableCluster(port = 55432) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-cluster-"));
  tempDirs.push(rootDir);
  const localDir = path.join(rootDir, ".local");
  const dataDir = path.join(localDir, "pgdata");
  const siblingKeep = path.join(localDir, "keep-me.txt");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "PG_VERSION"), "18\n");
  fs.writeFileSync(
    path.join(dataDir, "postgresql.conf"),
    `${PROJECT_PG_CONF_MARKER}\nlisten_addresses = '127.0.0.1'\nport = ${port}\n`,
  );
  fs.writeFileSync(siblingKeep, "keep");
  return { rootDir, localDir, dataDir, siblingKeep };
}

function makeFakeAdminClient(row: Record<string, unknown> | null, failQuery = false) {
  const queries: string[] = [];
  return {
    queries,
    connect: vi.fn(async () => {}),
    end: vi.fn(async () => {}),
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (failQuery) {
        throw new Error("identity query failed");
      }
      if (sql.includes("inet_server_port()")) {
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    }),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("FIX-05 & FIX-R2-03 administrative bootstrap target & identity verification", () => {
  it("accepts isolated local port 55432 and rejects system port 5432 without CI flag", () => {
    expect(
      validateAdminBootstrapTarget("postgresql://postgres:pw@127.0.0.1:55432/postgres", {}).port,
    ).toBe(55432);
    expect(() =>
      validateAdminBootstrapTarget("postgresql://postgres:pw@127.0.0.1:5432/postgres", {}),
    ).toThrow(/unexpected port 5432/);
  });

  it("accepts disposable CI target when explicitly authorised and rejects CI override in production", () => {
    const target = validateAdminBootstrapTarget(
      "postgresql://postgres:pw@127.0.0.1:5432/postgres",
      { CI: "true", ALLOW_CI_DB_BOOTSTRAP: "true" },
    );
    expect(target.allowCi).toBe(true);
    expect(target.port).toBe(5432);

    expect(() =>
      validateAdminBootstrapTarget("postgresql://postgres:pw@127.0.0.1:5432/postgres", {
        CI: "true",
        ALLOW_CI_DB_BOOTSTRAP: "true",
        NODE_ENV: "production",
      }),
    ).toThrow(/forbidden when NODE_ENV=production/);
  });

  it("rejects remote hosts, non-postgres databases, and query overrides", () => {
    expect(() =>
      validateAdminBootstrapTarget("postgresql://postgres:pw@db.example.com:55432/postgres", {}),
    ).toThrow(/loopback host/);
    expect(() =>
      validateAdminBootstrapTarget("postgresql://postgres:pw@127.0.0.1:55432/other_db", {}),
    ).toThrow(/admin database/);
    expect(() =>
      validateAdminBootstrapTarget(
        "postgresql://postgres:pw@127.0.0.1:55432/postgres?host=db.example.com",
        {},
      ),
    ).toThrow(/disallowed query parameters/);
  });

  it("verifies exact local cluster identity (db, role, superuser, port, canonical data_directory)", async () => {
    const { dataDir } = createDisposableCluster();
    const validRow = {
      db: "postgres",
      role: "postgres",
      server_port: 55432,
      data_dir: dataDir,
      rolsuper: true,
      rolcreaterole: true,
      rolcreatedb: true,
    };

    const okClient = makeFakeAdminClient(validRow);
    const verified = await verifyAdminClusterIdentity(okClient, {
      expectedDatabase: "postgres",
      expectedPort: 55432,
      expectedRole: "postgres",
      expectedDataDir: dataDir,
      allowCi: false,
    });
    expect(verified.serverPort).toBe(55432);

    // Wrong data_directory
    const wrongDir = createDisposableCluster().dataDir;
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, data_dir: wrongDir }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/data_directory does not match/);

    // Unavailable data_directory
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, data_dir: null }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/unavailable or inaccessible/);

    // Wrong database, wrong role, wrong port, non-superuser, failed query
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, db: "other" }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/database mismatch/);
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, role: "other_admin" }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/role mismatch/);
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, server_port: 5432 }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/port mismatch/);
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient({ ...validRow, rolsuper: false }), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/lacks required superuser/);
    await expect(
      verifyAdminClusterIdentity(makeFakeAdminClient(validRow, true), {
        expectedDatabase: "postgres",
        expectedPort: 55432,
        expectedRole: "postgres",
        expectedDataDir: dataDir,
      }),
    ).rejects.toThrow(/identity query failed/);
  });

  it("never executes privileged mutations when bootstrap identity preflight fails", async () => {
    const { dataDir } = createDisposableCluster();
    const wrongDir = createDisposableCluster().dataDir;
    const fakeClient = makeFakeAdminClient({
      db: "postgres",
      role: "postgres",
      server_port: 55432,
      data_dir: wrongDir,
      rolsuper: true,
      rolcreaterole: true,
      rolcreatedb: true,
    });

    await expect(
      runBootstrap({
        env: {
          ADMIN_DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:55432/postgres",
          MIGRATOR_DB_PASSWORD: "pw1_unique_value",
          APP_DB_PASSWORD: "pw2_unique_value",
          WORKER_DB_PASSWORD: "pw5_unique_value",
          TEST_MIGRATOR_DB_PASSWORD: "pw3_unique_value",
          TEST_APP_DB_PASSWORD: "pw4_unique_value",
          TEST_WORKER_DB_PASSWORD: "pw6_unique_value",
        },
        expectedDataDir: dataDir,
        createClient: () => fakeClient,
      }),
    ).rejects.toThrow(/data_directory does not match/);

    // Only the single read-only identity query ran; zero CREATE/ALTER/GRANT mutations executed.
    expect(fakeClient.queries).toHaveLength(1);
    expect(fakeClient.queries[0]).toContain("inet_server_port()");
    expect(fakeClient.end).toHaveBeenCalledTimes(1);
  });
});

describe("FIX-R2-03 standalone test migration safeguards", () => {
  it("rejects dev roles, missing test URL, mismatched DBs, and query overrides", () => {
    expect(() =>
      resolveMigrationTarget({
        isTestTarget: true,
        env: {
          DATABASE_MIGRATION_URL: "postgresql://saved_resources_migrator:p@127.0.0.1:55432/dev",
        },
      }),
    ).toThrow(/DATABASE_TEST_MIGRATION_URL/);

    expect(() =>
      resolveMigrationTarget({
        isTestTarget: true,
        env: {
          DATABASE_TEST_MIGRATION_URL:
            "postgresql://saved_resources_migrator:p@127.0.0.1:55432/saved_resources_test",
        },
      }),
    ).toThrow(/not a dedicated test migration role/);

    expect(() =>
      resolveMigrationTarget({
        isTestTarget: true,
        env: {
          DATABASE_TEST_MIGRATION_URL:
            "postgresql://saved_resources_test_migrator:p@127.0.0.1:55432/saved_resources_test?dbname=saved_resources_dev",
        },
      }),
    ).toThrow(/disallowed connection-override query parameters/);

    expect(() =>
      resolveMigrationTarget({
        isTestTarget: true,
        env: {
          DATABASE_TEST_URL: "postgresql://saved_resources_test_app:p@127.0.0.1:55432/a_test",
          DATABASE_TEST_MIGRATION_URL:
            "postgresql://saved_resources_test_migrator:p@127.0.0.1:55432/b_test",
        },
      }),
    ).toThrow(/same effective database/);
  });

  it("never calls migration runner when connected identity verification fails", async () => {
    const migrateUpFn = vi.fn(async () => []);
    const fakeClient = {
      connect: vi.fn(async () => {}),
      end: vi.fn(async () => {}),
      query: vi.fn(async () => ({
        rows: [
          {
            db: "saved_resources_dev",
            role: "saved_resources_test_migrator",
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
            rolbypassrls: false,
          },
        ],
      })),
    };

    await expect(
      runMigrateCommand({
        action: "up",
        isTestTarget: true,
        env: {
          DATABASE_TEST_MIGRATION_URL:
            "postgresql://saved_resources_test_migrator:p@127.0.0.1:55432/saved_resources_test",
        },
        createClient: () => fakeClient,
        migrateUpFn,
      }),
    ).rejects.toThrow(/database identity mismatch/);

    expect(migrateUpFn).not.toHaveBeenCalled();
    expect(fakeClient.end).toHaveBeenCalledTimes(1);
  });
});

describe("FIX-06 & FIX-R2-02 fail-closed local database reset safeguards", () => {
  it("classifies pg_ctl status outcomes strictly (fail-closed)", () => {
    expect(classifyPgCtlStatus({ status: 0, signal: null })).toBe("running");
    expect(classifyPgCtlStatus({ status: 3, signal: null })).toBe("stopped");
    expect(classifyPgCtlStatus({ status: 4, signal: null })).toBe("invalid_dir");
    expect(classifyPgCtlStatus({ status: 1, signal: null })).toBe("unknown");
    expect(classifyPgCtlStatus({ status: null, signal: "SIGKILL" })).toBe("unknown");
    expect(classifyPgCtlStatus({ status: 3, error: new Error("ENOENT") })).toBe("unknown");
  });

  it("validates LOCAL_PG_PORT strictly and rejects port 5432", () => {
    expect(validateLocalPgPort(undefined)).toBe(55432);
    expect(validateLocalPgPort("55433")).toBe(55433);
    expect(() => validateLocalPgPort("5432")).toThrow(/reserved for system PostgreSQL/);
    expect(() => validateLocalPgPort("abc")).toThrow(/Invalid LOCAL_PG_PORT/);
  });

  it("rejects arbitrary directories named pgdata without project cluster markers", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-fake-pg-"));
    tempDirs.push(rootDir);
    const localDir = path.join(rootDir, ".local");
    const dataDir = path.join(localDir, "pgdata");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "PG_VERSION"), "18\n");
    fs.writeFileSync(
      path.join(dataDir, "postgresql.conf"),
      "listen_addresses = '*'\nport = 5432\n",
    );

    expect(() => verifyClusterOwnership(dataDir, { expectedPort: 55432 })).toThrow(
      /missing the Saved Resources cluster marker/,
    );
  });

  it("rejects reset without --confirm, invalid/unknown status, failed stop, and ambiguous post-stop status", () => {
    const { rootDir, localDir, dataDir, siblingKeep } = createDisposableCluster();

    // Missing --confirm
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: false,
        getStatusFn: () => "stopped",
        stopFn: vi.fn(),
      }),
    ).toThrow(/--confirm/);

    // exit 4 / invalid_dir
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: true,
        getStatusFn: () => "invalid_dir",
        stopFn: vi.fn(),
      }),
    ).toThrow(/invalid_dir/);

    // unknown status
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: true,
        getStatusFn: () => "unknown",
        stopFn: vi.fn(),
      }),
    ).toThrow(/unknown/);

    // Still running after stop
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: true,
        getStatusFn: () => "running",
        stopFn: vi.fn(),
      }),
    ).toThrow(/expected cluster status "stopped"/);

    // Ambiguous post-stop status
    const statuses: Array<"running" | "unknown"> = ["running", "unknown"];
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: true,
        getStatusFn: () => statuses.shift() ?? "unknown",
        stopFn: vi.fn(),
      }),
    ).toThrow(/got "unknown"/);

    expect(fs.existsSync(dataDir)).toBe(true);
    expect(fs.existsSync(siblingKeep)).toBe(true);
  });

  it("rejects unexpected paths and symlink/junction escapes", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-reset-esc-"));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-reset-out-"));
    tempDirs.push(rootDir, outsideDir);

    const localDir = path.join(rootDir, ".local");
    fs.mkdirSync(localDir, { recursive: true });

    expect(() =>
      validateResetTarget({ rootDir, localDir, dataDir: path.join(localDir, "other") }),
    ).toThrow(/unexpected data directory/);

    const linkPath = path.join(localDir, "pgdata");
    fs.symlinkSync(outsideDir, linkPath, process.platform === "win32" ? "junction" : "dir");
    expect(() => validateResetTarget({ rootDir, localDir, dataDir: linkPath })).toThrow(
      /symbolic link or junction/,
    );
    expect(fs.existsSync(outsideDir)).toBe(true);
  });

  it("handles missing target idempotently and removes only verified disposable fixture when confirmed", () => {
    const { rootDir, localDir, dataDir, siblingKeep } = createDisposableCluster();
    let status: "running" | "stopped" = "running";
    const stopFn = vi.fn(() => {
      status = "stopped";
    });

    performGuardedReset({
      rootDir,
      localDir,
      dataDir,
      confirmed: true,
      getStatusFn: () => status,
      stopFn,
      log: () => {},
    });
    expect(stopFn).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(dataDir)).toBe(false);
    expect(fs.existsSync(siblingKeep)).toBe(true);

    // Calling reset again on genuinely missing target succeeds idempotently.
    expect(() =>
      performGuardedReset({
        rootDir,
        localDir,
        dataDir,
        confirmed: true,
        getStatusFn: () => "stopped",
        stopFn: vi.fn(),
        log: () => {},
      }),
    ).not.toThrow();
  });
});
