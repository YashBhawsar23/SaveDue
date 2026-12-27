import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildExplicitPgClientConfig,
  buildSanitizedPgSubprocessEnv,
  encryptBackupBuffer,
  executeEncryptedBackup,
  executeEncryptedRestore,
  validateBackupTargetUrl,
} from "./db-prod-backup.mjs";

const PASSPHRASE = "unit-test-backup-passphrase-123456";
const DRILL_SRC_URL = "postgresql://postgres:secret@127.0.0.1:55432/sr_backup_src_a1b2c3d4e5";
const DRILL_DST_URL = "postgresql://postgres:secret@127.0.0.1:55432/sr_backup_dst_a1b2c3d4e5";
const PROD_URL =
  "postgresql://neondb_owner:secret@ep-calm-hill-1234.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=verify-full";

function makeFakeClient(identityRow: Record<string, unknown>, privRow?: Record<string, unknown>) {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockImplementation((sql: string) => {
      if (sql.includes("has_schema_privilege")) {
        return Promise.resolve({
          rows: [privRow ?? { has_app_usage: true, missing_select_count: 0 }],
        });
      }
      return Promise.resolve({ rows: [identityRow] });
    }),
  };
}

describe("FIX-03 — db-prod-backup connection, privilege, env-isolation & cleanup safety", () => {
  it("rejects ambiguous URL parameters, missing role/db, inappropriate local drill targets, and unsafe prod targets", () => {
    // Ambiguous parameters
    for (const badParam of [
      "hostaddr=1.2.3.4",
      "options=-c%20search_path%3Dpublic",
      "service=x",
      "ssl=true",
      "user=other",
      "dbname=other",
    ]) {
      expect(() => validateBackupTargetUrl(`${PROD_URL}&${badParam}`, false)).toThrow(
        /Refusing|ambiguous|disallowed/,
      );
      expect(() => validateBackupTargetUrl(`${DRILL_SRC_URL}?${badParam}`, true)).toThrow(
        /Refusing|ambiguous|disallowed/,
      );
    }

    // Missing explicit username
    expect(() =>
      validateBackupTargetUrl("postgresql://127.0.0.1:55432/sr_backup_src_a1b2c3d4e5", true),
    ).toThrow(/explicit database username/);

    // Fragment forbidden
    expect(() => validateBackupTargetUrl(`${DRILL_SRC_URL}#frag`, true)).toThrow(/fragment/);

    // Local drill rejects unrelated or real dev/test/system DBs and non-55432 ports
    for (const forbiddenDb of [
      "saved_resources_dev",
      "saved_resources_test",
      "postgres",
      "template1",
      "unrelated_app",
    ]) {
      expect(() =>
        validateBackupTargetUrl(
          `postgresql://postgres:secret@127.0.0.1:55432/${forbiddenDb}`,
          true,
        ),
      ).toThrow(/unrelated database/);
    }
    expect(() =>
      validateBackupTargetUrl(
        "postgresql://postgres:secret@127.0.0.1:5432/sr_backup_src_a1b2c3d4e5",
        true,
      ),
    ).toThrow(/55432/);

    // Production rejects loopback, non-verify-full, and system/local DB names
    expect(() =>
      validateBackupTargetUrl(
        "postgresql://neondb_owner:secret@127.0.0.1:5432/neondb?sslmode=verify-full",
        false,
      ),
    ).toThrow(/loopback/);
    expect(() =>
      validateBackupTargetUrl(
        "postgresql://neondb_owner:secret@ep-calm-hill-1234.ap-southeast-1.aws.neon.tech:5432/neondb?sslmode=require",
        false,
      ),
    ).toThrow(/verify-full/);
    expect(() =>
      validateBackupTargetUrl(
        "postgresql://neondb_owner:secret@ep-calm-hill-1234.ap-southeast-1.aws.neon.tech:5432/postgres?sslmode=verify-full",
        false,
      ),
    ).toThrow(/system\/local database/);
  });

  it("strips inherited PG* env overrides and builds explicit pg.Client & subprocess settings", () => {
    const { target, password, ssl } = validateBackupTargetUrl(PROD_URL, false);
    const clientCfg = buildExplicitPgClientConfig({
      target,
      password,
      ssl,
      allowLocalDrill: false,
    });
    expect(clientCfg).toMatchObject({
      host: "ep-calm-hill-1234.ap-southeast-1.aws.neon.tech",
      port: 5432,
      user: "neondb_owner",
      password: "secret",
      database: "neondb",
      ssl: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    });
    expect("connectionString" in clientCfg).toBe(false);

    const pollutedEnv = {
      PATH: "/usr/bin",
      PGHOST: "evil.example.invalid",
      PGHOSTADDR: "198.51.100.9",
      PGPORT: "9999",
      PGDATABASE: "wrong_db",
      PGUSER: "wrong_user",
      PGPASSWORD: "wrong_password",
      PGSERVICE: "evil_service",
      PGSERVICEFILE: "/tmp/evil.conf",
      PGOPTIONS: "-c role=postgres",
      PGPASSFILE: "/tmp/evil.pgpass",
      PGSSLMODE: "disable",
      PGSSLROOTCERT: "/tmp/evil.crt",
      SECRET_UNRELATED: "must-not-leak",
    };

    const prodSubEnv = buildSanitizedPgSubprocessEnv({
      target,
      password,
      allowLocalDrill: false,
      sourceEnv: pollutedEnv,
    });
    expect(prodSubEnv.PATH).toBe("/usr/bin");
    expect(prodSubEnv.PGHOST).toBe("ep-calm-hill-1234.ap-southeast-1.aws.neon.tech");
    expect(prodSubEnv.PGPORT).toBe("5432");
    expect(prodSubEnv.PGDATABASE).toBe("neondb");
    expect(prodSubEnv.PGUSER).toBe("neondb_owner");
    expect(prodSubEnv.PGPASSWORD).toBe("secret");
    expect(prodSubEnv.PGSSLMODE).toBe("verify-full");
    expect(prodSubEnv.PGHOSTADDR).toBeUndefined();
    expect(prodSubEnv.PGSERVICE).toBeUndefined();
    expect(prodSubEnv.PGSERVICEFILE).toBeUndefined();
    expect(prodSubEnv.PGOPTIONS).toBeUndefined();
    expect(prodSubEnv.PGPASSFILE).toBeUndefined();
    expect(prodSubEnv.PGSSLROOTCERT).toBeUndefined();
    expect(prodSubEnv.SECRET_UNRELATED).toBeUndefined();
  });

  it("verifies database identity, role identity, BYPASSRLS/SELECT privileges for backup, and cleans up temp dirs on failure", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "s19-bk-unit-"));
    const outPath = path.join(tmpBase, "test.dump.enc");
    const execSpy = vi.fn();
    const beforeTmp = new Set(
      fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("sr-prod-bk-")),
    );

    try {
      // Wrong connected database
      await expect(
        executeEncryptedBackup({
          databaseUrl: DRILL_SRC_URL,
          outputEncPath: outPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient({
              db: "wrong_db",
              usr: "postgres",
              rolsuper: true,
              rolbypassrls: true,
              has_app_schema: true,
            }),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/Connected database mismatch/);

      // Wrong connected role
      await expect(
        executeEncryptedBackup({
          databaseUrl: DRILL_SRC_URL,
          outputEncPath: outPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient({
              db: "sr_backup_src_a1b2c3d4e5",
              usr: "wrong_role",
              rolsuper: true,
              rolbypassrls: true,
              has_app_schema: true,
            }),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/Connected role mismatch/);

      // Role lacking BYPASSRLS/SUPERUSER cannot execute full-fidelity FORCE RLS backup
      await expect(
        executeEncryptedBackup({
          databaseUrl: DRILL_SRC_URL,
          outputEncPath: outPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient({
              db: "sr_backup_src_a1b2c3d4e5",
              usr: "postgres",
              rolsuper: false,
              rolbypassrls: false,
              has_app_schema: true,
            }),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/lacks BYPASSRLS\/SUPERUSER/);

      // Role missing effective SELECT on app tables rejected
      await expect(
        executeEncryptedBackup({
          databaseUrl: DRILL_SRC_URL,
          outputEncPath: outPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient(
              {
                db: "sr_backup_src_a1b2c3d4e5",
                usr: "postgres",
                rolsuper: false,
                rolbypassrls: true,
                has_app_schema: true,
              },
              { has_app_usage: true, missing_select_count: 2 },
            ),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/lacks effective USAGE\/SELECT/);

      expect(execSpy).not.toHaveBeenCalled();

      const afterTmp = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("sr-prod-bk-"));
      expect(afterTmp.filter((f) => !beforeTmp.has(f))).toEqual([]);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("verifies restore identity, CREATE/BYPASSRLS privileges, refuses existing schema app, and leaves no temp dirs", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "s19-rst-unit-"));
    const inPath = path.join(tmpBase, "in.dump.enc");
    fs.writeFileSync(inPath, encryptBackupBuffer(Buffer.from("synthetic"), PASSPHRASE));
    const execSpy = vi.fn();
    const beforeTmp = new Set(
      fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("sr-prod-rst-")),
    );

    try {
      // Missing CREATE privilege in destination DB
      await expect(
        executeEncryptedRestore({
          databaseUrl: DRILL_DST_URL,
          inputEncPath: inPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient({
              db: "sr_backup_dst_a1b2c3d4e5",
              usr: "postgres",
              rolsuper: false,
              rolbypassrls: true,
              can_create_in_db: false,
              has_app_schema: false,
            }),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/lacks CREATE privilege/);

      // Destination already contains schema `app`
      await expect(
        executeEncryptedRestore({
          databaseUrl: DRILL_DST_URL,
          inputEncPath: inPath,
          passphrase: PASSPHRASE,
          allowLocalDrill: true,
          clientFactory: () =>
            makeFakeClient({
              db: "sr_backup_dst_a1b2c3d4e5",
              usr: "postgres",
              rolsuper: true,
              rolbypassrls: true,
              can_create_in_db: true,
              has_app_schema: true,
            }),
          execFileSyncFn: execSpy,
        }),
      ).rejects.toThrow(/already contains schema "app"/);

      expect(execSpy).not.toHaveBeenCalled();

      const afterTmp = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("sr-prod-rst-"));
      expect(afterTmp.filter((f) => !beforeTmp.has(f))).toEqual([]);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
