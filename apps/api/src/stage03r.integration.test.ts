import { randomBytes } from "node:crypto";
import {
  assertSameTestDatabaseTarget,
  changeCredentialPasswordTransactionally,
  closeDatabasePool,
  createDatabasePool,
  deleteUserAccountTransactionally,
  getCredentialPasswordHash,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { hashPassword } from "./auth-security.js";
import { loadApiConfig } from "./config.js";
import { MemoryEmailAdapter } from "./email.js";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";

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

const ORIGIN = "http://127.0.0.1:5173";
const TEST_SECRET = process.env.BETTER_AUTH_SECRET || randomBytes(48).toString("base64url");
const PASS_1 = "maple river lantern quiet cloud";
const PASS_2 = "amber cedar horizon silver stone";
const PASS_3 = "copper orchard velvet compass rain";

let pool: Pool;
let app: FastifyInstance;
let emailAdapter: MemoryEmailAdapter;
const ABS_MAX_MS = 30 * 24 * 3600 * 1000;

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  return list
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter((pair) => pair.length > 0 && !pair.endsWith("="))
    .join("; ");
}

async function cleanAuthTables() {
  await pool.query("DELETE FROM app.rate_limits");
  await pool.query("DELETE FROM app.verifications");
  await pool.query("DELETE FROM app.sessions");
  await pool.query("DELETE FROM app.accounts");
  await pool.query("DELETE FROM app.users");
}

async function registerVerifyAndSignIn(name: string, email: string, password: string) {
  const reg = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: ORIGIN },
    payload: { name, email, password },
  });
  expect(reg.statusCode).toBe(200);
  const verifyMsg = emailAdapter.getLatestFor(email, "email_verification");
  expect(verifyMsg?.actionUrl).toBeTruthy();
  const verifyUrl = new URL(verifyMsg!.actionUrl!);
  await app.inject({ method: "GET", url: `${verifyUrl.pathname}${verifyUrl.search}` });

  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: ORIGIN },
    payload: { email, password },
  });
  expect(signIn.statusCode).toBe(200);
  const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
  const me = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json<{
    user: { id: string; email: string };
    session: { id: string };
  }>();
  return {
    cookie,
    userId: me.user.id,
    sessionId: me.session.id,
    verifyLink: verifyMsg!.actionUrl!,
  };
}

const dbGuard = createVerifiedTestDbGuard();

beforeAll(async () => {
  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-s3r-int" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-s3r-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  emailAdapter = new MemoryEmailAdapter();
  app = await buildApp(
    loadApiConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      BETTER_AUTH_SECRET: TEST_SECRET,
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      EMAIL_TRANSPORT: "memory",
      SESSION_EXPIRES_IN_SECONDS: "3600",
      SESSION_UPDATE_AGE_SECONDS: "60",
      SESSION_ABSOLUTE_MAX_SECONDS: "7200",
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "50",
      AUTH_RATE_LIMIT_REGISTER_MAX: "50",
      AUTH_RATE_LIMIT_EMAIL_MAX: "20",
    }),
    { logger: false, databasePool: pool, emailAdapter },
  );
});

beforeEach(async () => {
  dbGuard.assertVerified();
  emailAdapter.clear();
  await cleanAuthTables();
});

afterAll(async () => {
  await dbGuard.cleanup({
    closeResources: async () => {
      await app?.close();
    },
    destructiveCleanup: cleanAuthTables,
  });
});

describe("Stage 03-R security & concurrency verification (real PostgreSQL 18.6)", () => {
  it("S3-39: rejects raw DB session tokens (unsigned cookie/bearer) and tampered signatures", async () => {
    const user = await registerVerifyAndSignIn("Token Check", "s339@example.invalid", PASS_1);

    const row = (
      await pool.query<{ token: string }>("SELECT token FROM app.sessions WHERE id = $1", [
        user.sessionId,
      ])
    ).rows[0]!;
    expect(row.token.length).toBeGreaterThan(16);

    // Legitimate HMAC-signed cookie works.
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: user.cookie } }))
        .statusCode,
    ).toBe(200);

    // Raw DB token unsigned cookie MUST fail.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: `better-auth.session_token=${row.token}` },
        })
      ).statusCode,
    ).toBe(401);

    // Tampered HMAC signature MUST fail.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: `${user.cookie.slice(0, -2)}XX` },
        })
      ).statusCode,
    ).toBe(401);

    // Raw DB token as Authorization: Bearer MUST fail.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { authorization: `Bearer ${row.token}` },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("propagates renewal Set-Cookie when due and rejects absolute-expired sessions cleanly", async () => {
    const shortApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        BETTER_AUTH_SECRET: TEST_SECRET,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        SESSION_EXPIRES_IN_SECONDS: "300",
        SESSION_UPDATE_AGE_SECONDS: "60",
        SESSION_ABSOLUTE_MAX_SECONDS: "3600",
      }),
      { logger: false, databasePool: pool, emailAdapter },
    );

    try {
      const user = await registerVerifyAndSignIn("Renew User", "renew@example.invalid", PASS_1);

      // Simulate session older than updateAge (60s): expires_at = now + 200s (< now + 300s - 60s).
      await pool.query(
        `UPDATE app.sessions
         SET expires_at = now() + interval '200 seconds', updated_at = now() - interval '120 seconds'
         WHERE id = $1`,
        [user.sessionId],
      );
      const renewedRes = await shortApp.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: user.cookie },
      });
      expect(renewedRes.statusCode).toBe(200);
      const renewedCookieHeader = renewedRes.headers["set-cookie"];
      expect(renewedCookieHeader).toBeDefined();

      // Simulate session past absolute max lifetime (3600s).
      await pool.query(
        `UPDATE app.sessions
         SET created_at = now() - interval '4000 seconds', expires_at = now() + interval '200 seconds'
         WHERE id = $1`,
        [user.sessionId],
      );
      const expiredRes = await shortApp.inject({
        method: "GET",
        url: "/api/me",
        headers: { cookie: user.cookie },
      });
      expect(expiredRes.statusCode).toBe(401);
      expect(expiredRes.json<{ error: { code: string } }>().error.code).toBe("SESSION_EXPIRED");
      const remaining = await pool.query("SELECT 1 FROM app.sessions WHERE id = $1", [
        user.sessionId,
      ]);
      expect(remaining.rowCount).toBe(0);
    } finally {
      await shortApp.close();
    }
  });

  it("prevents an old email verification JWT from verifying a newly registered account with the same email", async () => {
    const email = "reused-email@example.invalid";
    const reg1 = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "First Instance", email, password: PASS_1 },
    });
    expect(reg1.statusCode).toBe(200);
    const oldVerifyUrl = new URL(
      emailAdapter.getLatestFor(email, "email_verification")!.actionUrl!,
    );

    // Delete first account instance entirely.
    await pool.query("DELETE FROM app.users WHERE email = $1", [email]);

    // Register a brand-new account instance with the same email.
    emailAdapter.clear();
    const reg2 = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Second Instance", email, password: PASS_2 },
    });
    expect(reg2.statusCode).toBe(200);

    // Attempt to verify second account using FIRST account's verification JWT -> MUST fail!
    await app.inject({
      method: "GET",
      url: `${oldVerifyUrl.pathname}${oldVerifyUrl.search}`,
    });
    const user2 = (
      await pool.query<{ email_verified: boolean }>(
        "SELECT email_verified FROM app.users WHERE email = $1",
        [email],
      )
    ).rows[0]!;
    expect(user2.email_verified).toBe(false);
  });

  it("FIX-S3R-02: prevents stale password verification and session revocation races via locking + CAS", async () => {
    const user = await registerVerifyAndSignIn("Race User", "race@example.invalid", PASS_1);
    const oldHash = (await getCredentialPasswordHash(pool, user.userId))!;
    const newHashA = await hashPassword(PASS_2);
    const newHashB = await hashPassword(PASS_3);

    // 1. Concurrent compare-and-set password changes with the same expected hash -> strictly 1 wins.
    const [pwA, pwB] = await Promise.all([
      changeCredentialPasswordTransactionally(
        pool,
        user.userId,
        oldHash,
        newHashA,
        user.sessionId,
        ABS_MAX_MS,
      ),
      changeCredentialPasswordTransactionally(
        pool,
        user.userId,
        oldHash,
        newHashB,
        user.sessionId,
        ABS_MAX_MS,
      ),
    ]);
    const outcomes = [pwA, pwB];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(outcomes.filter((r) => !r.ok && r.reason === "password_stale")).toHaveLength(1);

    // 2. Account deletion using stale oldHash is rejected and preserves account.
    const staleDel = await deleteUserAccountTransactionally(
      pool,
      user.userId,
      "race@example.invalid",
      oldHash,
      user.sessionId,
      ABS_MAX_MS,
    );
    expect(staleDel).toEqual({ ok: false, reason: "password_stale" });
    expect(
      (await pool.query("SELECT 1 FROM app.users WHERE id = $1", [user.userId])).rowCount,
    ).toBe(1);

    // 3. Account deletion and password change reject revoked session IDs even with current hash.
    const latestHash = (await getCredentialPasswordHash(pool, user.userId))!;
    const revokedDel = await deleteUserAccountTransactionally(
      pool,
      user.userId,
      "race@example.invalid",
      latestHash,
      "nonexistent-or-revoked-session",
      ABS_MAX_MS,
    );
    expect(revokedDel).toEqual({ ok: false, reason: "session_invalid" });

    const revokedPw = await changeCredentialPasswordTransactionally(
      pool,
      user.userId,
      latestHash,
      newHashA,
      "nonexistent-or-revoked-session",
      ABS_MAX_MS,
    );
    expect(revokedPw).toEqual({ ok: false, reason: "session_invalid" });
  });

  it("FIX-S3R-02: still returns 200 (notificationSent: false) when post-commit password-change email fails", async () => {
    const failingEmail = {
      mode: "memory" as const,
      async send() {
        throw new Error("SYNTHETIC_EMAIL_OUTAGE");
      },
    };
    const user = await registerVerifyAndSignIn(
      "EmailFail User",
      "emailfail@example.invalid",
      PASS_1,
    );

    const outageApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        BETTER_AUTH_SECRET: TEST_SECRET,
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
      }),
      { logger: false, databasePool: pool, emailAdapter: failingEmail },
    );

    try {
      const res = await outageApp.inject({
        method: "POST",
        url: "/api/account/password",
        headers: { origin: ORIGIN, cookie: user.cookie },
        payload: { currentPassword: PASS_1, newPassword: PASS_2 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: "ok", notificationSent: false });

      // Old password fails, new password succeeds.
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/sign-in/email",
            headers: { origin: ORIGIN },
            payload: { email: "emailfail@example.invalid", password: PASS_1 },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/sign-in/email",
            headers: { origin: ORIGIN },
            payload: { email: "emailfail@example.invalid", password: PASS_2 },
          })
        ).statusCode,
      ).toBe(200);
    } finally {
      await outageApp.close();
    }
  });
});
