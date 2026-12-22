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
import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";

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
const PASS_A = "maple river lantern quiet pine";
const PASS_B = "copper orchard velvet cloud rain";

function extractCookieHeader(setCookies: string | string[] | undefined): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("FIX-S6R-01.2 server-side expected session context consistency", () => {
  let pool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string }> = [];

  async function clearData() {
    dbGuard.assertVerified();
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
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(reg.statusCode).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
    expect(verifyMsg?.actionUrl).toBeTruthy();
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token")!;
    const verify = await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`,
    });
    expect(verify.statusCode).toBe(302);
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const data = me.json() as { user: { id: string }; session: { id: string } };
    return { cookie, userId: data.user.id, sessionId: data.session.id };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-s6r-ctx" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s6r-ctx-mig" },
        ),
      expectedRuntime: expectedTestTarget,
      expectedMigration: expectedMigTarget,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    await clearData();

    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: "s6r_context_test_secret_with_entropy_1234567890",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      AUTH_RATE_LIMIT_ENABLED: "false",
    });

    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(apiConfig, {
      databasePool: pool,
      emailAdapter: {
        ...baseEmail,
        async send(message) {
          capturedEmails.push({
            to: message.to,
            ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
          });
          return { delivered: true, transport: "test-capture" };
        },
      },
    });
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
      },
      destructiveCleanup: clearData,
    });
  });

  it("rejects mismatched user/session headers before private reads or writes and never grants auth", async () => {
    const alice = await registerVerifyAndSignIn("Alice", "s6r-alice@example.invalid", PASS_A);
    const bob = await registerVerifyAndSignIn("Bob", "s6r-bob@example.invalid", PASS_B);

    // 1. Unauthenticated request with forged expected headers still returns 401.
    const unauth = await app.inject({
      method: "GET",
      url: "/api/resources",
      headers: {
        [EXPECTED_USER_ID_HEADER]: alice.userId,
        [EXPECTED_SESSION_ID_HEADER]: alice.sessionId,
      },
    });
    expect(unauth.statusCode).toBe(401);

    // 2. Stale Alice tab submitting with Bob's cookie is rejected BEFORE reading or creating data.
    const staleRead = await app.inject({
      method: "GET",
      url: "/api/resources",
      headers: {
        cookie: bob.cookie,
        [EXPECTED_USER_ID_HEADER]: alice.userId,
        [EXPECTED_SESSION_ID_HEADER]: alice.sessionId,
      },
    });
    expect(staleRead.statusCode).toBe(409);
    expect(staleRead.json().error.code).toBe(SESSION_CONTEXT_MISMATCH_CODE);

    const staleWrite = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: {
        origin: ORIGIN,
        cookie: bob.cookie,
        [EXPECTED_USER_ID_HEADER]: alice.userId,
        [EXPECTED_SESSION_ID_HEADER]: alice.sessionId,
      },
      payload: { url: "https://example.com/must-not-save" },
    });
    expect(staleWrite.statusCode).toBe(409);
    expect(staleWrite.json().error.code).toBe(SESSION_CONTEXT_MISMATCH_CODE);

    // 3. Matching headers succeed and confirm nothing was saved for Bob.
    const bobList = await app.inject({
      method: "GET",
      url: "/api/resources",
      headers: {
        cookie: bob.cookie,
        [EXPECTED_USER_ID_HEADER]: bob.userId,
        [EXPECTED_SESSION_ID_HEADER]: bob.sessionId,
      },
    });
    expect(bobList.statusCode).toBe(200);
    expect(bobList.json().items).toEqual([]);

    // 4. Omitting headers remains backwards compatible.
    const legacyCall = await app.inject({
      method: "GET",
      url: "/api/resources",
      headers: { cookie: alice.cookie },
    });
    expect(legacyCall.statusCode).toBe(200);
  });

  it("FIX-S6R2-01.3: rejects stale sign-out with mismatched expected session context without revoking newer session", async () => {
    const alice = await registerVerifyAndSignIn("Alice SO", "s6r2-alice@example.invalid", PASS_A);
    const bob = await registerVerifyAndSignIn("Bob SO", "s6r2-bob@example.invalid", PASS_B);

    // 1. Stale Alice tab sending expected Alice headers alongside Bob's shared cookie
    // must get 409 SESSION_CONTEXT_MISMATCH and MUST NOT revoke Bob's session.
    const staleSignOut = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: {
        origin: ORIGIN,
        cookie: bob.cookie,
        [EXPECTED_USER_ID_HEADER]: alice.userId,
        [EXPECTED_SESSION_ID_HEADER]: alice.sessionId,
      },
      payload: {},
    });
    expect(staleSignOut.statusCode).toBe(409);
    expect(staleSignOut.json().error.code).toBe(SESSION_CONTEXT_MISMATCH_CODE);

    // Bob's session must still be active and valid.
    const bobStillValid = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: bob.cookie },
    });
    expect(bobStillValid.statusCode).toBe(200);
    expect(bobStillValid.json().user.id).toBe(bob.userId);

    // 2. Matching expected headers allow Bob to sign out normally.
    const matchingSignOut = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: {
        origin: ORIGIN,
        cookie: bob.cookie,
        [EXPECTED_USER_ID_HEADER]: bob.userId,
        [EXPECTED_SESSION_ID_HEADER]: bob.sessionId,
      },
      payload: {},
    });
    expect(matchingSignOut.statusCode).toBe(200);

    const bobAfter = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: bob.cookie },
    });
    expect(bobAfter.statusCode).toBe(401);

    // 3. Omitting expected headers on sign-out remains backwards compatible for Alice.
    const legacySignOut = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(legacySignOut.statusCode).toBe(200);
  });
});
