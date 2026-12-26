import {
  OwnerDatabaseIdentityError,
  decodeOwnerUsersCursor,
  encodeOwnerUsersCursor,
  isValidCanonicalPgTimestamp,
  loadOwnerDatabaseConfig,
  loadTestOwnerDatabaseConfig,
  withVerifiedOwnerClient,
} from "@saved-resources/database";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { loadApiConfig } from "./config.js";
import { isOwnerIdentity } from "./owner-routes.js";

describe("Stage 17.1-R owner config, identity, least-privilege & cursor hardening", () => {
  it("disables owner administration by default and ignores owner ID/email when disabled", () => {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      OWNER_USER_ID: "owner-123",
      OWNER_EXPECTED_EMAIL: "owner@example.invalid",
    });
    expect(cfg.OWNER_ADMIN_ENABLED).toBe(false);
    expect(cfg.OWNER_USER_ID).toBeUndefined();
    expect(cfg.OWNER_EXPECTED_EMAIL).toBeUndefined();
    expect(
      isOwnerIdentity(cfg, {
        userId: "owner-123",
        email: "owner@example.invalid",
        emailVerified: true,
      }),
    ).toBe(false);
  });

  it("fails closed when OWNER_ADMIN_ENABLED=true without OWNER_USER_ID or with bad email", () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        OWNER_ADMIN_ENABLED: "true",
      }),
    ).toThrow(/OWNER_USER_ID/i);

    expect(() =>
      loadApiConfig({
        NODE_ENV: "test",
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: "owner-123",
        OWNER_EXPECTED_EMAIL: "not-an-email",
      }),
    ).toThrow(/OWNER_EXPECTED_EMAIL/i);
  });

  it("enforces immutable OWNER_USER_ID + verified email + optional expected email binding", () => {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      OWNER_ADMIN_ENABLED: "true",
      OWNER_USER_ID: "owner-123",
      OWNER_EXPECTED_EMAIL: "Owner@Example.Invalid",
    });
    expect(cfg.OWNER_EXPECTED_EMAIL).toBe("owner@example.invalid");
    expect(
      isOwnerIdentity(cfg, {
        userId: "owner-123",
        email: "owner@example.invalid",
        emailVerified: true,
      }),
    ).toBe(true);
    expect(
      isOwnerIdentity(cfg, {
        userId: "owner-999",
        email: "owner@example.invalid",
        emailVerified: true,
      }),
    ).toBe(false);
    expect(
      isOwnerIdentity(cfg, {
        userId: "owner-123",
        email: "owner@example.invalid",
        emailVerified: false,
      }),
    ).toBe(false);
    expect(
      isOwnerIdentity(cfg, {
        userId: "owner-123",
        email: "changed@example.invalid",
        emailVerified: true,
      }),
    ).toBe(false);
  });

  it("FIX-S17.1R-02: preserves full 6-digit PostgreSQL microsecond precision in cursors without emails", () => {
    const tsHigh = "2026-12-26T10:11:12.123900Z";
    const tsMid = "2026-12-26T10:11:12.123500Z";
    expect(isValidCanonicalPgTimestamp(tsHigh)).toBe(true);
    expect(isValidCanonicalPgTimestamp("2026-12-26T10:11:12.123Z")).toBe(false);
    expect(isValidCanonicalPgTimestamp("2026-02-30T10:11:12.123456Z")).toBe(false);

    const cHigh = encodeOwnerUsersCursor({ createdAtCursor: tsHigh, id: "user-abc-1" });
    const cMid = encodeOwnerUsersCursor({ createdAtCursor: tsMid, id: "user-abc-2" });
    expect(cHigh).not.toBe(cMid);
    expect(Buffer.from(cHigh, "base64url").toString("utf8")).not.toContain("@");
    expect(decodeOwnerUsersCursor(cHigh)).toEqual({ createdAtCursor: tsHigh, id: "user-abc-1" });
    expect(decodeOwnerUsersCursor(cMid)).toEqual({ createdAtCursor: tsMid, id: "user-abc-2" });

    // Truncated millisecond cursor MUST be rejected
    const truncated = Buffer.from(
      JSON.stringify({
        v: 1,
        scope: "owner-users",
        createdAt: "2026-12-26T10:11:12.123Z",
        id: "user-abc-1",
      }),
      "utf8",
    ).toString("base64url");
    expect(decodeOwnerUsersCursor(truncated)).toBeNull();

    // Extra key / email injection MUST be rejected
    const extraKey = Buffer.from(
      JSON.stringify({
        v: 1,
        scope: "owner-users",
        createdAt: tsHigh,
        id: "user-abc-1",
        email: "leak@example.invalid",
      }),
      "utf8",
    ).toString("base64url");
    expect(decodeOwnerUsersCursor(extraKey)).toBeNull();
    expect(decodeOwnerUsersCursor("bad!")).toBeNull();
    expect(decodeOwnerUsersCursor("")).toBeNull();
  });

  it("FIX-S17.1R-01: enforces explicit owner username, target environment match, distinct roles, and TLS verify-full", () => {
    const devRuntime = "postgresql://saved_resources_app:pw@127.0.0.1:55432/saved_resources_dev";
    const devOwner = "postgresql://saved_resources_owner:pw@127.0.0.1:55432/saved_resources_dev";

    // Valid matching config passes
    expect(
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL: devOwner,
      }).poolMax,
    ).toBe(2);

    // Missing DATABASE_URL fails closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_OWNER_URL: devOwner,
      }),
    ).toThrow(/DATABASE_URL/i);

    // Missing username fails closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL: "postgresql://127.0.0.1:55432/saved_resources_dev",
      }),
    ).toThrow(/username/i);

    // Reserved admin username fails closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL: "postgresql://postgres:pw@127.0.0.1:55432/saved_resources_dev",
      }),
    ).toThrow(/administrative/i);

    // Mismatched database name (dev vs test crossover) fails closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL:
          "postgresql://saved_resources_owner:pw@127.0.0.1:55432/saved_resources_test",
      }),
    ).toThrow(/same host, port, and database/i);

    // Mismatched host / port fails closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL:
          "postgresql://saved_resources_owner:pw@127.0.0.1:55433/saved_resources_dev",
      }),
    ).toThrow(/same host, port, and database/i);

    // Ambiguous query parameters fail closed
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "development",
        DATABASE_URL: devRuntime,
        DATABASE_OWNER_URL: `${devOwner}?dbname=saved_resources_test`,
      }),
    ).toThrow(/disallowed query parameters/i);

    // App / worker / migration / admin role reuse fails closed
    for (const key of [
      "DATABASE_URL",
      "DATABASE_WORKER_URL",
      "DATABASE_MIGRATION_URL",
      "ADMIN_DATABASE_URL",
    ] as const) {
      expect(() =>
        loadOwnerDatabaseConfig({
          NODE_ENV: "development",
          DATABASE_URL: devRuntime,
          [key]:
            key === "DATABASE_URL"
              ? "postgresql://shared_role:pw@127.0.0.1:55432/saved_resources_dev"
              : "postgresql://shared_role:pw@127.0.0.1:55432/postgres",
          DATABASE_OWNER_URL: "postgresql://shared_role:pw@127.0.0.1:55432/saved_resources_dev",
        }),
      ).toThrow(/distinct/i);
    }

    // Production requires sslmode=verify-full and allows managed PG hosts
    const prodRuntime =
      "postgresql://saved_resources_app:pw@ep-example.neon.tech:5432/neondb?sslmode=verify-full";
    expect(() =>
      loadOwnerDatabaseConfig({
        NODE_ENV: "production",
        DATABASE_URL: prodRuntime,
        DATABASE_OWNER_URL:
          "postgresql://saved_resources_owner:pw@ep-example.neon.tech:5432/neondb?sslmode=require",
      }),
    ).toThrow(/verify-full/i);

    const prodValid = loadOwnerDatabaseConfig({
      NODE_ENV: "production",
      DATABASE_URL: prodRuntime,
      DATABASE_OWNER_URL:
        "postgresql://saved_resources_owner:pw@ep-example.neon.tech:5432/neondb?sslmode=verify-full",
    });
    expect(prodValid.ssl).toEqual({ rejectUnauthorized: true, minVersion: "TLSv1.2" });

    expect(() =>
      loadTestOwnerDatabaseConfig({
        DATABASE_TEST_URL:
          "postgresql://saved_resources_test_app:pw@127.0.0.1:55432/saved_resources_test",
        DATABASE_TEST_OWNER_URL:
          "postgresql://saved_resources_test_app:pw@127.0.0.1:55432/saved_resources_test",
      }),
    ).toThrow(/distinct/i);
  });

  it("FIX-S17.1R-01: withVerifiedOwnerClient executes ZERO directory SQL and destroys bad client on identity failure", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("current_database()")) {
        return {
          rows: [
            {
              db: "saved_resources_dev",
              role: "saved_resources_owner",
              rolsuper: false,
              rolcreatedb: false,
              rolcreaterole: false,
              rolbypassrls: false,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const release = vi.fn();
    const fakePool = {
      connect: vi.fn(async () => ({ query, release }) as unknown as PoolClient),
    } as unknown as Pool;
    const directoryFn = vi.fn(async () => "SHOULD_NOT_RUN");

    await expect(
      withVerifiedOwnerClient(
        fakePool,
        {
          expectedDatabase: "saved_resources_test",
          expectedRole: "saved_resources_test_owner",
        },
        directoryFn,
      ),
    ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);

    expect(directoryFn).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(true);
  });
});
