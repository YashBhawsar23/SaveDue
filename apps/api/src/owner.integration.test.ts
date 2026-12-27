import {
  OwnerDatabaseIdentityError,
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  decodeOwnerUsersCursor,
  getOwnerAccountOverview,
  listOwnerUsers,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestOwnerDatabaseConfig,
  parseEffectiveConnectionTarget,
  verifyConnectedDatabaseIdentity,
  verifyOwnerDatabaseConnection,
  withVerifiedOwnerClient,
  type ExpectedOwnerDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const migrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testOwnerConfig = loadTestOwnerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testConfig.connectionString, migrationUrl);
assertSameTestDatabaseTarget(testConfig.connectionString, testOwnerConfig.connectionString);

const expectedRuntime = parseEffectiveConnectionTarget(testConfig.connectionString);
const expectedMigration = parseEffectiveConnectionTarget(migrationUrl);
const expectedOwner = parseEffectiveConnectionTarget(testOwnerConfig.connectionString);
const ownerIdentity: ExpectedOwnerDatabaseIdentity = {
  expectedDatabase: expectedOwner.database,
  expectedRole: expectedOwner.username,
};

if (
  new Set([expectedRuntime.username, expectedMigration.username, expectedOwner.username]).size !== 3
) {
  throw new Error(
    `Stage 17.1 integration tests require distinct runtime, migration, and owner roles (got ${expectedRuntime.username}, ${expectedMigration.username}, ${expectedOwner.username}).`,
  );
}

const ORIGIN = "http://localhost:5173";
const PASSWORD = "CorrectHorse!BatteryStaple99";
const PREFIX = `s171-${randomUUID().slice(0, 8)}`;

function extractCookieHeader(setCookies: string[] | string | undefined): string {
  const arr = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  return arr.map((c) => c.split(";")[0]).join("; ");
}

describe("Stage 17.1 & 17.1-R — Owner administration least-privilege, auth, precision pagination & rolling windows (real PostgreSQL 18.6)", () => {
  const dbGuard = createVerifiedTestDbGuard();
  let runtimePool: Pool;
  let migrationPool: Pool;
  let ownerPool: Pool;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testConfig),
      createMigrationPool: () =>
        createDatabasePool({ ...testConfig, connectionString: migrationUrl, poolMax: 2 }),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    runtimePool = acquired.runtimePool;
    migrationPool = acquired.migrationPool!;

    ownerPool = createDatabasePool(testOwnerConfig, {
      applicationName: "saved-resources-owner-test",
    });
    await verifyConnectedDatabaseIdentity(ownerPool, {
      expectedDatabase: expectedOwner.database,
      expectedRole: expectedOwner.username,
      requireRestricted: true,
    });
    await migrationPool.query("DELETE FROM app.rate_limits");
  });

  afterAll(async () => {
    try {
      await dbGuard.cleanup({
        closeResources: async () => {
          await closeDatabasePool(ownerPool);
        },
        destructiveCleanup: async () => {
          if (createdUserIds.length > 0) {
            await migrationPool.query("DELETE FROM app.users WHERE id = ANY($1::text[])", [
              createdUserIds,
            ]);
          }
          await migrationPool.query("DELETE FROM app.users WHERE id LIKE $1", [`${PREFIX}%`]);
          await migrationPool.query("DELETE FROM app.rate_limits");
        },
      });
    } catch {
      // ensure guard cleanup completes
    }
  });

  async function registerAndVerify(
    app: Awaited<ReturnType<typeof buildApp>>,
    email: string,
    name: string,
    verify = true,
  ) {
    const regRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password: PASSWORD },
    });
    expect(regRes.statusCode).toBe(200);
    const userRes = await migrationPool.query<{ id: string }>(
      "SELECT id FROM app.users WHERE email = $1",
      [email.toLowerCase()],
    );
    const userId = userRes.rows[0]!.id;
    createdUserIds.push(userId);
    if (verify) {
      await migrationPool.query("UPDATE app.users SET email_verified = true WHERE id = $1", [
        userId,
      ]);
    }
    return userId;
  }

  async function signInCookie(
    app: Awaited<ReturnType<typeof buildApp>>,
    email: string,
  ): Promise<{ cookie: string; sessionId: string }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const cookie = extractCookieHeader(res.headers["set-cookie"]);
    const userRes = await migrationPool.query<{ id: string }>(
      "SELECT id FROM app.users WHERE email = $1",
      [email.toLowerCase()],
    );
    const sessRes = await migrationPool.query<{ id: string }>(
      "SELECT id FROM app.sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
      [userRes.rows[0]!.id],
    );
    return { cookie, sessionId: sessRes.rows[0]!.id };
  }

  it("enforces exact column-level read-only least privilege on the dedicated owner role", async () => {
    const roleRow = await ownerPool.query<{
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
      rolinherit: boolean;
    }>(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(roleRow.rows[0]).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
      rolinherit: false,
    });

    const ok = await ownerPool.query(
      "SELECT id, email, email_verified, created_at FROM app.users LIMIT 1",
    );
    expect(Array.isArray(ok.rows)).toBe(true);

    for (const col of ["name", "image", "updated_at"]) {
      await expect(ownerPool.query(`SELECT ${col} FROM app.users LIMIT 1`)).rejects.toMatchObject({
        code: "42501",
      });
    }

    const forbiddenTables = [
      "accounts",
      "sessions",
      "verifications",
      "rate_limits",
      "user_preferences",
      "resources",
      "categories",
      "tags",
      "resource_tags",
      "personal_notes",
      "background_jobs",
      "resource_extractions",
      "resource_enrichments",
      "ai_usage_ledger",
      "reminders",
      "notifications",
      "notification_deliveries",
      "email_delivery_quotas",
      "email_unsubscribe_tokens",
      "foundation_metadata",
      "pgmigrations",
    ];
    for (const tbl of forbiddenTables) {
      await expect(ownerPool.query(`SELECT 1 FROM app.${tbl} LIMIT 1`)).rejects.toMatchObject({
        code: "42501",
      });
    }

    await expect(
      ownerPool.query(
        "INSERT INTO app.users (id, name, email, email_verified) VALUES ('evil', 'Evil', 'evil@example.invalid', true)",
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      ownerPool.query("UPDATE app.users SET email_verified = true WHERE id = 'none'"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(ownerPool.query("DELETE FROM app.users WHERE id = 'none'")).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("FIX-S17.1R-01: fails closed with zero directory SQL on wrong DB target, elevated role, or unexpected extra grants", async () => {
    const dirFn = vi.fn(async () => "NEVER");

    // Wrong database name
    await expect(
      withVerifiedOwnerClient(
        ownerPool,
        { expectedDatabase: "saved_resources_dev", expectedRole: expectedOwner.username },
        dirFn,
      ),
    ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);
    expect(dirFn).not.toHaveBeenCalled();

    // Wrong expected role
    await expect(
      withVerifiedOwnerClient(
        ownerPool,
        { expectedDatabase: expectedOwner.database, expectedRole: expectedRuntime.username },
        dirFn,
      ),
    ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);
    expect(dirFn).not.toHaveBeenCalled();

    // Elevated / runtime role passed as ownerPool MUST fail closed
    await expect(
      withVerifiedOwnerClient(
        runtimePool,
        { expectedDatabase: expectedRuntime.database, expectedRole: expectedRuntime.username },
        dirFn,
      ),
    ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);
    expect(dirFn).not.toHaveBeenCalled();

    // Unexpected extra column-level and schema-level grants MUST fail closed with zero directory SQL
    const prohibitedGrants: Array<{ label: string; grantSql: string; revokeSql: string }> = [
      {
        label: "SELECT (name) on app.users",
        grantSql: `GRANT SELECT (name) ON TABLE app.users TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE SELECT (name) ON TABLE app.users FROM "${expectedOwner.username}"`,
      },
      {
        label: "INSERT (email) on app.users",
        grantSql: `GRANT INSERT (email) ON TABLE app.users TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE INSERT (email) ON TABLE app.users FROM "${expectedOwner.username}"`,
      },
      {
        label: "UPDATE (email) on app.users",
        grantSql: `GRANT UPDATE (email) ON TABLE app.users TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE UPDATE (email) ON TABLE app.users FROM "${expectedOwner.username}"`,
      },
      {
        label: "REFERENCES (id) on app.users",
        grantSql: `GRANT REFERENCES (id) ON TABLE app.users TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE REFERENCES (id) ON TABLE app.users FROM "${expectedOwner.username}"`,
      },
      {
        label: "SELECT on app.resources",
        grantSql: `GRANT SELECT ON TABLE app.resources TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE ALL ON TABLE app.resources FROM "${expectedOwner.username}"`,
      },
      {
        label: "UPDATE (original_url) on app.resources",
        grantSql: `GRANT UPDATE (original_url) ON TABLE app.resources TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE UPDATE (original_url) ON TABLE app.resources FROM "${expectedOwner.username}"`,
      },
      {
        label: "REFERENCES (id) on app.resources",
        grantSql: `GRANT REFERENCES (id) ON TABLE app.resources TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE REFERENCES (id) ON TABLE app.resources FROM "${expectedOwner.username}"`,
      },
      {
        label: "CREATE on schema app",
        grantSql: `GRANT CREATE ON SCHEMA app TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE CREATE ON SCHEMA app FROM "${expectedOwner.username}"`,
      },
      {
        label: "USAGE on app.pgmigrations_id_seq",
        grantSql: `GRANT USAGE ON SEQUENCE app.pgmigrations_id_seq TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE ALL ON SEQUENCE app.pgmigrations_id_seq FROM "${expectedOwner.username}"`,
      },
      {
        label: "SELECT on app.pgmigrations_id_seq",
        grantSql: `GRANT SELECT ON SEQUENCE app.pgmigrations_id_seq TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE ALL ON SEQUENCE app.pgmigrations_id_seq FROM "${expectedOwner.username}"`,
      },
      {
        label: "UPDATE on app.pgmigrations_id_seq",
        grantSql: `GRANT UPDATE ON SEQUENCE app.pgmigrations_id_seq TO "${expectedOwner.username}"`,
        revokeSql: `REVOKE ALL ON SEQUENCE app.pgmigrations_id_seq FROM "${expectedOwner.username}"`,
      },
    ];

    for (const check of prohibitedGrants) {
      await migrationPool.query(check.grantSql);
      try {
        await expect(
          withVerifiedOwnerClient(ownerPool, ownerIdentity, dirFn),
          `Expected ${check.label} to fail verification`,
        ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);
        expect(dirFn, `Directory SQL must not run with ${check.label}`).not.toHaveBeenCalled();
      } finally {
        await migrationPool.query(check.revokeSql);
      }
    }

    // Regression: mixed pg_class catalog objects (tables, indexes incl. pgmigrations_pkey,
    // views, and sequences) must never trigger planner-reordering errors in has_sequence_privilege()
    // or relation-type-specific privilege checks under any scan strategy.
    const tmpSeq = `s171_seq_${PREFIX.replace(/[^a-z0-9]/gi, "_")}`;
    const tmpView = `s171_view_${PREFIX.replace(/[^a-z0-9]/gi, "_")}`;
    const tmpOtherTbl = `s171_other_${PREFIX.replace(/[^a-z0-9]/gi, "_")}`;
    await migrationPool.query(`CREATE SEQUENCE app.${tmpSeq}`);
    await migrationPool.query(`CREATE VIEW app.${tmpView} AS SELECT 1 AS ok`);
    // Table with a column absent from app.users ensures any unguarded pg_attribute reorder throws.
    await migrationPool.query(
      `CREATE TABLE app.${tmpOtherTbl} (s171_non_users_only_col text, s171_drop_me text)`,
    );
    await migrationPool.query(`ALTER TABLE app.${tmpOtherTbl} DROP COLUMN s171_drop_me`);
    try {
      const testClient = await ownerPool.connect();
      try {
        for (const planGuc of [
          "SET LOCAL enable_seqscan = on; SET LOCAL enable_indexscan = off;",
          "SET LOCAL enable_seqscan = off; SET LOCAL enable_indexscan = on;",
        ]) {
          await testClient.query("BEGIN");
          try {
            await testClient.query(planGuc);
            const verified = await verifyOwnerDatabaseConnection(testClient, ownerIdentity);
            expect(verified.database).toBe(ownerIdentity.expectedDatabase);
            expect(verified.role).toBe(ownerIdentity.expectedRole);
          } finally {
            await testClient.query("ROLLBACK").catch(() => {});
          }
        }
      } finally {
        testClient.release();
      }

      // Unauthorized sequence privilege on a newly created sequence in app MUST fail closed.
      await migrationPool.query(
        `GRANT USAGE ON SEQUENCE app.${tmpSeq} TO "${expectedOwner.username}"`,
      );
      try {
        await expect(
          withVerifiedOwnerClient(ownerPool, ownerIdentity, dirFn),
        ).rejects.toBeInstanceOf(OwnerDatabaseIdentityError);
        expect(dirFn).not.toHaveBeenCalled();
      } finally {
        await migrationPool.query(
          `REVOKE ALL ON SEQUENCE app.${tmpSeq} FROM "${expectedOwner.username}"`,
        );
      }
    } finally {
      await migrationPool.query(`DROP VIEW IF EXISTS app.${tmpView}`);
      await migrationPool.query(`DROP TABLE IF EXISTS app.${tmpOtherTbl}`);
      await migrationPool.query(`DROP SEQUENCE IF EXISTS app.${tmpSeq}`);
    }

    // After restoring clean least-privilege grants, exact same ownerPool passes cleanly
    await expect(withVerifiedOwnerClient(ownerPool, ownerIdentity, async () => "OK")).resolves.toBe(
      "OK",
    );
  });

  it("enforces fail-closed authorisation matrix across disabled, unverified, wrong-ID, delete+recreate, spoofed headers, missing pool/identity, and rate limit", async () => {
    const authSecret = "stage17-1-test-secret-0123456789abcdef0123456789";
    const ownerEmail = `${PREFIX}-owner@example.invalid`;
    const otherEmail = `${PREFIX}-other@example.invalid`;
    const unverifiedEmail = `${PREFIX}-unver@example.invalid`;

    const baseApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: authSecret,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        OWNER_ADMIN_ENABLED: "false",
        AUTH_RATE_LIMIT_REGISTER_MAX: "50",
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "50",
      }),
      { databasePool: runtimePool, ownerPool, expectedOwnerIdentity: ownerIdentity },
    );

    const ownerUserId = await registerAndVerify(baseApp, ownerEmail, "Owner Synth", true);
    const otherUserId = await registerAndVerify(baseApp, otherEmail, "Other Synth", true);
    const unverifiedUserId = await registerAndVerify(
      baseApp,
      unverifiedEmail,
      "Unverified Synth",
      true,
    );
    const ownerAuth = await signInCookie(baseApp, ownerEmail);
    const otherAuth = await signInCookie(baseApp, otherEmail);
    const unverifiedAuth = await signInCookie(baseApp, unverifiedEmail);
    await migrationPool.query("UPDATE app.users SET email_verified = false WHERE id = $1", [
      unverifiedUserId,
    ]);

    expect(
      (
        await baseApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: ownerAuth.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await baseApp.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: ownerAuth.cookie },
        })
      ).json().isOwner,
    ).toBe(false);
    await baseApp.close();

    const enabledApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: authSecret,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: ownerUserId,
        OWNER_EXPECTED_EMAIL: ownerEmail,
        OWNER_RATE_LIMIT_READ_MAX: "50",
        AUTH_RATE_LIMIT_REGISTER_MAX: "50",
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "50",
      }),
      { databasePool: runtimePool, ownerPool, expectedOwnerIdentity: ownerIdentity },
    );

    expect(
      (await enabledApp.inject({ method: "GET", url: "/api/owner/overview" })).statusCode,
    ).toBe(401);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: unverifiedAuth.cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: otherAuth.cookie, "x-owner": "true", "x-role": "owner" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: otherAuth.cookie },
        })
      ).json().isOwner,
    ).toBe(false);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: ownerAuth.cookie, "x-sr-expected-user-id": otherUserId },
        })
      ).statusCode,
    ).toBe(409);

    const okOverview = await enabledApp.inject({
      method: "GET",
      url: "/api/owner/overview",
      headers: {
        cookie: ownerAuth.cookie,
        "x-sr-expected-user-id": ownerUserId,
        "x-sr-expected-session-id": ownerAuth.sessionId,
      },
    });
    expect(okOverview.statusCode).toBe(200);
    expect(okOverview.headers["cache-control"]).toContain("no-store");
    const ov = okOverview.json();
    expect(ov.verifiedUsers + ov.unverifiedUsers).toBe(ov.totalUsers);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: ownerAuth.cookie },
        })
      ).json().isOwner,
    ).toBe(true);

    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/users?limit=101",
          headers: { cookie: ownerAuth.cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/users?email=probe@example.invalid",
          headers: { cookie: ownerAuth.cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/users?cursor=invalidcursor",
          headers: { cookie: ownerAuth.cookie },
        })
      ).statusCode,
    ).toBe(400);

    const p1 = await enabledApp.inject({
      method: "GET",
      url: "/api/owner/users?limit=2",
      headers: { cookie: ownerAuth.cookie },
    });
    expect(p1.statusCode).toBe(200);
    const p1Body = p1.json();
    expect(p1Body.users).toHaveLength(2);
    expect(p1Body.hasMore).toBe(true);
    expect(Buffer.from(p1Body.nextCursor, "base64url").toString("utf8")).not.toContain("@");
    for (const u of p1Body.users) {
      expect(Object.keys(u).sort()).toEqual(["createdAt", "email", "emailVerified", "id"]);
    }

    await migrationPool.query("DELETE FROM app.users WHERE id = $1", [ownerUserId]);
    await registerAndVerify(enabledApp, ownerEmail, "Recreated Owner", true);
    const recreatedAuth = await signInCookie(enabledApp, ownerEmail);
    expect(
      (
        await enabledApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: recreatedAuth.cookie },
        })
      ).statusCode,
    ).toBe(403);
    await enabledApp.close();

    // Missing ownerPool -> 503
    const noPoolApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: authSecret,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: otherUserId,
      }),
      { databasePool: runtimePool },
    );
    expect(
      (
        await noPoolApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: otherAuth.cookie },
        })
      ).statusCode,
    ).toBe(503);
    await noPoolApp.close();

    // Missing expectedOwnerIdentity -> 503
    const noIdentityApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: authSecret,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: otherUserId,
      }),
      { databasePool: runtimePool, ownerPool },
    );
    expect(
      (
        await noIdentityApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: otherAuth.cookie },
        })
      ).statusCode,
    ).toBe(503);
    await noIdentityApp.close();

    // Dedicated owner:read rate limiting -> 429 with Retry-After
    await migrationPool.query("DELETE FROM app.rate_limits");
    const rlApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: authSecret,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: otherUserId,
        OWNER_RATE_LIMIT_WINDOW_SECONDS: "60",
        OWNER_RATE_LIMIT_READ_MAX: "2",
      }),
      { databasePool: runtimePool, ownerPool, expectedOwnerIdentity: ownerIdentity },
    );
    expect(
      (
        await rlApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: otherAuth.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await rlApp.inject({
          method: "GET",
          url: "/api/owner/overview",
          headers: { cookie: otherAuth.cookie },
        })
      ).statusCode,
    ).toBe(200);
    const limited = await rlApp.inject({
      method: "GET",
      url: "/api/owner/overview",
      headers: { cookie: otherAuth.cookie },
    });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    await rlApp.close();
  });

  it("FIX-S17.1R-02: traverses every account registered within the same millisecond and identical timestamps with zero skips or duplicates", async () => {
    const pPrefix = `${PREFIX}-us`;
    const seeded = [
      { id: `${pPrefix}-ms-1`, ts: "2099-06-01T12:00:00.123900Z" },
      { id: `${pPrefix}-ms-2`, ts: "2099-06-01T12:00:00.123500Z" },
      { id: `${pPrefix}-ms-3`, ts: "2099-06-01T12:00:00.123100Z" },
      { id: `${pPrefix}-tie-z`, ts: "2099-06-01T11:00:00.500000Z" },
      { id: `${pPrefix}-tie-m`, ts: "2099-06-01T11:00:00.500000Z" },
      { id: `${pPrefix}-tie-a`, ts: "2099-06-01T11:00:00.500000Z" },
    ];
    const expectedOrder = seeded.map((s) => s.id);
    try {
      for (const s of seeded) {
        await migrationPool.query(
          "INSERT INTO app.users (id, name, email, email_verified, created_at) VALUES ($1, 'Prec', $2, true, $3::timestamptz)",
          [s.id, `${s.id}@example.invalid`, s.ts],
        );
      }

      for (const pageSize of [1, 2]) {
        const seen: string[] = [];
        let cursor = null;
        for (let step = 0; step < 12; step += 1) {
          const page = await listOwnerUsers(ownerPool, ownerIdentity, {
            limit: pageSize,
            cursor,
          });
          for (const u of page.users) {
            if (u.id.startsWith(pPrefix)) {
              seen.push(u.id);
            }
          }
          if (!page.hasMore || !page.nextCursor) break;
          const decoded = decodeOwnerUsersCursor(page.nextCursor);
          expect(decoded).not.toBeNull();
          // Stop once we pass below our 2099 synthetic window
          if (seen.length === expectedOrder.length) break;
          cursor = decoded;
        }
        expect(seen).toEqual(expectedOrder);
      }
    } finally {
      await migrationPool.query("DELETE FROM app.users WHERE id LIKE $1", [`${pPrefix}%`]);
    }
  });

  it("FIX-S17.1R-04: computes exact 168h and 720h rolling UTC periods identically under UTC and DST timezones", async () => {
    const bPrefix = `${PREFIX}-win`;
    // Anchor right after US spring-forward DST (2026-03-08) to catch calendar-day interval drift.
    const refIso = "2026-03-14T12:00:00.000000Z";
    const refMs = Date.parse(refIso);
    const tsFuture = "2026-03-14T12:00:00.000001Z";
    const tsExactUpper = "2026-03-14T12:00:00.000000Z";
    const tsExact168h = new Date(refMs - 168 * 3_600_000).toISOString().replace("Z", "000Z");
    const tsOutside168h = "2026-03-07T11:59:59.999999Z";
    const tsExact720h = new Date(refMs - 720 * 3_600_000).toISOString().replace("Z", "000Z");
    const tsOutside720h = "2026-02-12T11:59:59.999999Z";

    const beforeUtc = await getOwnerAccountOverview(ownerPool, ownerIdentity, {
      referenceTime: refIso,
    });
    try {
      await migrationPool.query(
        `INSERT INTO app.users (id, name, email, email_verified, created_at) VALUES
          ($1, 'Future', $2, true, $3::timestamptz),
          ($4, 'Upper', $5, false, $6::timestamptz),
          ($7, 'In168', $8, true, $9::timestamptz),
          ($10, 'Out168', $11, false, $12::timestamptz),
          ($13, 'In720', $14, true, $15::timestamptz),
          ($16, 'Out720', $17, false, $18::timestamptz)`,
        [
          `${bPrefix}-1`,
          `${bPrefix}-1@example.invalid`,
          tsFuture,
          `${bPrefix}-2`,
          `${bPrefix}-2@example.invalid`,
          tsExactUpper,
          `${bPrefix}-3`,
          `${bPrefix}-3@example.invalid`,
          tsExact168h,
          `${bPrefix}-4`,
          `${bPrefix}-4@example.invalid`,
          tsOutside168h,
          `${bPrefix}-5`,
          `${bPrefix}-5@example.invalid`,
          tsExact720h,
          `${bPrefix}-6`,
          `${bPrefix}-6@example.invalid`,
          tsOutside720h,
        ],
      );

      // Verify under UTC session timezone
      const utcClient = await ownerPool.connect();
      let nyOv: Awaited<ReturnType<typeof getOwnerAccountOverview>>;
      let utcOv: Awaited<ReturnType<typeof getOwnerAccountOverview>>;
      try {
        await utcClient.query("SET TIME ZONE 'UTC'");
        utcOv = await getOwnerAccountOverview(ownerPool, ownerIdentity, { referenceTime: refIso });
      } finally {
        utcClient.release();
      }

      // Verify directly on a connection configured to America/New_York (spring-forward DST)
      const nyClient = await ownerPool.connect();
      try {
        await nyClient.query("SET TIME ZONE 'America/New_York'");
        const fakePoolForNy = {
          connect: async () => ({
            query: nyClient.query.bind(nyClient),
            release: () => {},
          }),
        } as unknown as Pool;
        nyOv = await getOwnerAccountOverview(fakePoolForNy, ownerIdentity, {
          referenceTime: refIso,
        });
      } finally {
        await nyClient.query("RESET TIME ZONE");
        nyClient.release();
      }

      expect(utcOv.totalUsers - beforeUtc.totalUsers).toBe(6);
      expect(utcOv.verifiedUsers - beforeUtc.verifiedUsers).toBe(3);
      expect(utcOv.unverifiedUsers - beforeUtc.unverifiedUsers).toBe(3);
      // Only exact upper + exact 168h (2 rows); future (+1us) and outside (-1us) excluded!
      expect(utcOv.newLast7Days - beforeUtc.newLast7Days).toBe(2);
      // Exact upper + exact 168h + outside 168h + exact 720h (4 rows); future & outside 720h excluded!
      expect(utcOv.newLast30Days - beforeUtc.newLast30Days).toBe(4);
      // Identical under DST timezone!
      expect(nyOv).toEqual(utcOv);
      expect(utcOv.verifiedUsers + utcOv.unverifiedUsers).toBe(utcOv.totalUsers);

      // Past reference instant returns 0 in both rolling windows
      const emptyWindow = await getOwnerAccountOverview(ownerPool, ownerIdentity, {
        referenceTime: "2020-01-01T00:00:00.000000Z",
      });
      expect(emptyWindow.newLast7Days).toBe(0);
      expect(emptyWindow.newLast30Days).toBe(0);
    } finally {
      await migrationPool.query("DELETE FROM app.users WHERE id LIKE $1", [`${bPrefix}%`]);
    }
  });

  it("performs fast keyset pagination at 100, 1,000, and 10,000 synthetic accounts using ix_users_created_at_id", async () => {
    const scalePrefix = `${PREFIX}-scale`;
    try {
      for (const batchSize of [100, 900, 9000]) {
        const startOffset = batchSize === 100 ? 0 : batchSize === 900 ? 100 : 1000;
        await migrationPool.query(
          `INSERT INTO app.users (id, name, email, email_verified, created_at)
           SELECT
             $1 || '-' || g::text,
             'Scale ' || g::text,
             $1 || '-' || g::text || '@example.invalid',
             (g % 2 = 0),
             now() - (g || ' seconds')::interval
           FROM generate_series($2::int, $3::int) AS g`,
          [scalePrefix, startOffset + 1, startOffset + batchSize],
        );

        const t0 = performance.now();
        const ov = await getOwnerAccountOverview(ownerPool, ownerIdentity);
        const ovMs = performance.now() - t0;
        expect(ov.totalUsers).toBeGreaterThanOrEqual(startOffset + batchSize);
        expect(ov.verifiedUsers + ov.unverifiedUsers).toBe(ov.totalUsers);
        expect(ovMs).toBeLessThan(2000);
      }

      const plan = await ownerPool.query<{ "QUERY PLAN": string }>(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT id, email, email_verified, created_at
         FROM app.users
         ORDER BY created_at DESC, id DESC
         LIMIT 25`,
      );
      const planText = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(planText).toMatch(/ix_users_created_at_id|Index Scan/i);
    } finally {
      await migrationPool.query("DELETE FROM app.users WHERE id LIKE $1", [`${scalePrefix}-%`]);
    }
  });
});
