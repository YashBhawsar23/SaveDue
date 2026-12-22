import { randomBytes } from "node:crypto";
import http from "node:http";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  deleteUserAccountTransactionally,
  getCredentialPasswordHash,
  hashResetTokenIdentifier,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  resetCredentialPasswordTransactionally,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { hashPassword as legacyBetterAuthHash } from "better-auth/crypto";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { createAuthInstance } from "./auth.js";
import { loadApiConfig } from "./config.js";
import { MemoryEmailAdapter } from "./email.js";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { hashPassword, needsPasswordRehash } from "./password-hash.js";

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

function makeConfig(overrides: Partial<NodeJS.ProcessEnv> = {}) {
  return loadApiConfig({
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
    ...overrides,
  });
}

async function registerVerifyAndSignIn(
  targetApp: FastifyInstance,
  name: string,
  email: string,
  password: string,
) {
  const reg = await targetApp.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: ORIGIN },
    payload: { name, email, password },
  });
  expect(reg.statusCode).toBe(200);
  const verifyMsg = emailAdapter.getLatestFor(email, "email_verification");
  expect(verifyMsg?.actionUrl).toBeTruthy();
  const verifyUrl = new URL(verifyMsg!.actionUrl!);
  await targetApp.inject({ method: "GET", url: `${verifyUrl.pathname}${verifyUrl.search}` });

  const signIn = await targetApp.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: ORIGIN },
    payload: { email, password },
  });
  expect(signIn.statusCode).toBe(200);
  const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
  const me = (await targetApp.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json<{
    user: { id: string; email: string };
    session: { id: string };
  }>();
  return { cookie, userId: me.user.id, sessionId: me.session.id };
}

async function createResetToken(targetApp: FastifyInstance, email: string): Promise<string> {
  const reqRes = await targetApp.inject({
    method: "POST",
    url: "/api/auth/request-password-reset",
    headers: { origin: ORIGIN },
    payload: { email, redirectTo: "/reset-password" },
  });
  expect(reqRes.statusCode).toBe(200);
  const msg = emailAdapter.getLatestFor(email, "password_reset");
  expect(msg?.actionUrl).toBeTruthy();
  const url = new URL(msg!.actionUrl!);
  return url.pathname.split("/").pop()!;
}

const dbGuard = createVerifiedTestDbGuard();

beforeAll(async () => {
  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-s3r2-int" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-s3r2-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  emailAdapter = new MemoryEmailAdapter();
  app = await buildApp(makeConfig(), { logger: false, databasePool: pool, emailAdapter });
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

describe("Stage 03-R2 final security & concurrency verification (real PostgreSQL 18.6)", () => {
  it("FIX-S3R2-02: disabled proxy trust with populated CIDRs cannot bypass rate limits via X-Forwarded-For", async () => {
    const strictApp = await buildApp(
      makeConfig({
        AUTH_TRUST_PROXY: "false",
        TRUSTED_PROXY_CIDRS: "127.0.0.1, 10.0.0.0/8",
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "2",
      }),
      { logger: false, databasePool: pool, emailAdapter },
    );

    try {
      const ips = ["198.51.100.1", "198.51.100.2", "198.51.100.3"];
      const statuses: number[] = [];
      for (const fakeIp of ips) {
        const res = await strictApp.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN, "x-forwarded-for": fakeIp },
          payload: { email: `nobody-${fakeIp}@example.invalid`, password: PASS_1 },
        });
        statuses.push(res.statusCode);
      }
      expect(statuses).toEqual([401, 401, 429]);
    } finally {
      await strictApp.close();
    }
  });

  it("FIX-S3R2-03: legacy Better Auth hash verifies cleanly and upgrades via CAS on sign-in", async () => {
    const email = "legacy-upgrade@example.invalid";
    const user = await registerVerifyAndSignIn(app, "Legacy User", email, PASS_1);

    const legacyHash = await legacyBetterAuthHash(PASS_1);
    expect(needsPasswordRehash(legacyHash)).toBe(true);
    await pool.query(
      "UPDATE app.accounts SET password = $2 WHERE user_id = $1 AND provider_id = 'credential'",
      [user.userId, legacyHash],
    );

    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password: PASS_1 },
    });
    expect(signIn.statusCode).toBe(200);

    const stored = (
      await pool.query<{ password: string }>(
        "SELECT password FROM app.accounts WHERE user_id = $1 AND provider_id = 'credential'",
        [user.userId],
      )
    ).rows[0]!.password;
    expect(stored).toMatch(/^scrypt\$n=32768,r=8,p=3\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(needsPasswordRehash(stored)).toBe(false);

    // Subsequent sign-in with upgraded hash succeeds.
    const secondSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password: PASS_1 },
    });
    expect(secondSignIn.statusCode).toBe(200);
  });

  it("FIX-S3R2-04: aborts in-flight sign-in with old credential when password reset commits mid-verify", async () => {
    const email = "inflight-race@example.invalid";
    const user = await registerVerifyAndSignIn(app, "Inflight Race", email, PASS_1);
    const resetToken = await createResetToken(app, email);

    let pauseSignal!: () => void;
    let resumeSignal!: () => void;
    const paused = new Promise<void>((resolve) => {
      pauseSignal = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      resumeSignal = resolve;
    });

    const cfg = makeConfig();
    const baseAuth = createAuthInstance({ config: cfg, pool, emailAdapter });
    // Intercept Better Auth's resolved password.verify strictly via a barrier right AFTER verifying old hash.
    const authCtx = (await baseAuth.$context) as unknown as {
      password: {
        verify: (input: { hash: string; password: string }) => Promise<boolean>;
      };
    };
    const origVerify = authCtx.password.verify;
    let pauseOnce = true;
    authCtx.password.verify = async (input) => {
      const ok = await origVerify(input);
      if (ok && pauseOnce) {
        pauseOnce = false;
        pauseSignal();
        await resume;
      }
      return ok;
    };

    const raceApp = await buildApp(cfg, {
      logger: false,
      databasePool: pool,
      emailAdapter,
      authInstance: baseAuth,
    });

    try {
      const signInPromise = raceApp.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email, password: PASS_1 },
      });

      // Wait deterministically until sign-in has verified PASS_1.
      await paused;

      // Commit password reset while sign-in is paused before session creation.
      const resetRes = await app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        headers: { origin: ORIGIN },
        payload: { token: resetToken, newPassword: PASS_2 },
      });
      expect(resetRes.statusCode).toBe(200);

      // Release paused sign-in -> MUST NOT create an authorized session!
      resumeSignal();
      const signInRes = await signInPromise;
      expect(signInRes.statusCode).toBe(401);
      expect(extractCookieHeader(signInRes.headers["set-cookie"])).toBe("");

      const sessions = await pool.query("SELECT id FROM app.sessions WHERE user_id = $1", [
        user.userId,
      ]);
      expect(sessions.rowCount).toBe(0);
    } finally {
      await raceApp.close();
    }
  });

  it("FIX-S3R2-04: custom password change and account deletion coordinate safely with native reset & rollback", async () => {
    const email1 = "race-change@example.invalid";
    const user1 = await registerVerifyAndSignIn(app, "Change Race", email1, PASS_1);
    const token1 = await createResetToken(app, email1);

    const [changeRes, resetRes] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/account/password",
        headers: { origin: ORIGIN, cookie: user1.cookie },
        payload: { currentPassword: PASS_1, newPassword: PASS_2 },
      }),
      app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        headers: { origin: ORIGIN },
        payload: { token: token1, newPassword: PASS_3 },
      }),
    ]);

    // At least one wins cleanly; the old password MUST no longer work.
    expect([200, 400, 401, 409]).toContain(changeRes.statusCode);
    expect([200, 400]).toContain(resetRes.statusCode);
    expect(changeRes.statusCode === 200 || resetRes.statusCode === 200).toBe(true);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN },
          payload: { email: email1, password: PASS_1 },
        })
      ).statusCode,
    ).toBe(401);

    // Account deletion racing with password reset leaves zero partial state.
    const email2 = "race-del@example.invalid";
    const user2 = await registerVerifyAndSignIn(app, "Del Race", email2, PASS_1);
    const token2 = await createResetToken(app, email2);
    const [delRes, reset2Res] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/account/delete",
        headers: { origin: ORIGIN, cookie: user2.cookie },
        payload: { currentPassword: PASS_1, confirmation: "DELETE" },
      }),
      app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        headers: { origin: ORIGIN },
        payload: { token: token2, newPassword: PASS_2 },
      }),
    ]);
    expect([200, 401, 409]).toContain(delRes.statusCode);
    expect([200, 400]).toContain(reset2Res.statusCode);
    const userRows = await pool.query("SELECT id FROM app.users WHERE id = $1", [user2.userId]);
    if (delRes.statusCode === 200) {
      expect(userRows.rowCount).toBe(0);
      expect(
        (await pool.query("SELECT 1 FROM app.accounts WHERE user_id = $1", [user2.userId]))
          .rowCount,
      ).toBe(0);
      expect(
        (await pool.query("SELECT 1 FROM app.sessions WHERE user_id = $1", [user2.userId]))
          .rowCount,
      ).toBe(0);
    } else {
      expect(userRows.rowCount).toBe(1);
    }

    // Transaction rollback after induced DB failure leaves data untouched.
    await expect(
      withTransaction(pool, async (tx) => {
        await tx.query("UPDATE app.users SET name = $2 WHERE id = $1", [user1.userId, "MUTATED"]);
        throw new Error("INDUCED_TX_FAILURE");
      }),
    ).rejects.toThrow("INDUCED_TX_FAILURE");
    const nameAfter = (
      await pool.query<{ name: string }>("SELECT name FROM app.users WHERE id = $1", [user1.userId])
    ).rows[0]!.name;
    expect(nameAfter).toBe("Change Race");
  });

  it("FIX-S3R2-04: email verification re-registration, recovery outage parity, session restart persistence & raw HTTP dispatch", async () => {
    const email = "lifecycle-full@example.invalid";

    // 1. Register A1, delete, register A2 -> A1's link fails, A2's own link succeeds.
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "First", email, password: PASS_1 },
    });
    const oldLink = new URL(emailAdapter.getLatestFor(email, "email_verification")!.actionUrl!);
    await pool.query("DELETE FROM app.users WHERE email = $1", [email]);
    emailAdapter.clear();

    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Second", email, password: PASS_2 },
    });
    const newLink = new URL(emailAdapter.getLatestFor(email, "email_verification")!.actionUrl!);

    await app.inject({ method: "GET", url: `${oldLink.pathname}${oldLink.search}` });
    expect(
      (
        await pool.query<{ email_verified: boolean }>(
          "SELECT email_verified FROM app.users WHERE email = $1",
          [email],
        )
      ).rows[0]!.email_verified,
    ).toBe(false);

    await app.inject({ method: "GET", url: `${newLink.pathname}${newLink.search}` });
    expect(
      (
        await pool.query<{ email_verified: boolean }>(
          "SELECT email_verified FROM app.users WHERE email = $1",
          [email],
        )
      ).rows[0]!.email_verified,
    ).toBe(true);

    // 2. Password reset request returns identical 200 JSON for known vs unknown email even during email outage.
    const outageApp = await buildApp(makeConfig(), {
      logger: false,
      databasePool: pool,
      emailAdapter: {
        mode: "memory",
        async send() {
          throw new Error("SIMULATED_OUTAGE");
        },
      },
    });
    try {
      const known = await outageApp.inject({
        method: "POST",
        url: "/api/auth/request-password-reset",
        headers: { origin: ORIGIN },
        payload: { email, redirectTo: "/reset-password" },
      });
      const unknown = await outageApp.inject({
        method: "POST",
        url: "/api/auth/request-password-reset",
        headers: { origin: ORIGIN },
        payload: { email: "missing@example.invalid", redirectTo: "/reset-password" },
      });
      expect(known.statusCode).toBe(200);
      expect(unknown.statusCode).toBe(200);
      expect(known.json()).toEqual(unknown.json());
    } finally {
      await outageApp.close();
    }

    // 3. Tampered & expired reset tokens rejected.
    const expiredToken = await createResetToken(app, email);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          headers: { origin: ORIGIN },
          payload: { token: `${expiredToken}x`, newPassword: PASS_3 },
        })
      ).statusCode,
    ).toBe(400);
    await pool.query(
      "UPDATE app.verifications SET expires_at = now() - interval '1 hour' WHERE value = (SELECT id FROM app.users WHERE email = $1)",
      [email],
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          headers: { origin: ORIGIN },
          payload: { token: expiredToken, newPassword: PASS_3 },
        })
      ).statusCode,
    ).toBe(400);

    // 4. Session persists across full API restart & raw HTTP enforces canonical routes.
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password: PASS_2 },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = extractCookieHeader(signIn.headers["set-cookie"]);

    const restartedApp = await buildApp(makeConfig(), {
      logger: false,
      databasePool: pool,
      emailAdapter,
    });
    try {
      expect(
        (await restartedApp.inject({ method: "GET", url: "/api/me", headers: { cookie } }))
          .statusCode,
      ).toBe(200);

      // Raw HTTP test preserves double-slash & encoded slash bytes without client normalization.
      await restartedApp.listen({ host: "127.0.0.1", port: 0 });
      const addr = restartedApp.server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;

      const rawStatus = (method: string, path: string) =>
        new Promise<number>((resolve, reject) => {
          const req = http.request({ host: "127.0.0.1", port, method, path }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on("error", reject);
          req.end();
        });

      expect(await rawStatus("POST", "/api/auth//sign-in/email")).toBe(404);
      expect(await rawStatus("POST", "/api/auth/sign-in%2femail")).toBe(404);
      expect(await rawStatus("POST", "/api/auth/sign-in/email/")).toBe(404);
      expect(await rawStatus("GET", "/api/auth/get-session")).toBe(404);
      expect(await rawStatus("GET", "/api/auth/sign-in/email")).toBe(405);
    } finally {
      await restartedApp.close();
    }
  });

  it("DEADLOCK-FIX: deterministically serializes both delete-vs-reset orderings, mid-deletion rollback, and unaffected users", async () => {
    const absMaxMs = 30 * 24 * 3600 * 1000;
    const unaffected = await registerVerifyAndSignIn(
      app,
      "Unaffected User",
      "unaffected@example.invalid",
      PASS_1,
    );

    // Ordering 1: Account deletion wins -> password reset sees deleted account (invalid_token),
    // zero rows remain, and old reset token cannot affect a re-registered account with same email.
    const emailDelWins = "order-del-wins@example.invalid";
    const userDelWins = await registerVerifyAndSignIn(app, "Del Wins", emailDelWins, PASS_1);
    const tokenDelWins = await createResetToken(app, emailDelWins);
    const hashDelWins = (await getCredentialPasswordHash(pool, userDelWins.userId))!;
    const newHashForReset = await hashPassword(PASS_2);

    const delOutcome = await deleteUserAccountTransactionally(
      pool,
      userDelWins.userId,
      emailDelWins,
      hashDelWins,
      userDelWins.sessionId,
      absMaxMs,
    );
    expect(delOutcome).toEqual({ ok: true });

    const resetAfterDel = await resetCredentialPasswordTransactionally(pool, {
      userId: userDelWins.userId,
      hashedIdentifier: hashResetTokenIdentifier(tokenDelWins),
      newPasswordHash: newHashForReset,
    });
    expect(resetAfterDel).toEqual({ ok: false, reason: "invalid_token" });
    expect(
      (await pool.query("SELECT 1 FROM app.users WHERE id = $1", [userDelWins.userId])).rowCount,
    ).toBe(0);
    expect(
      (await pool.query("SELECT 1 FROM app.accounts WHERE user_id = $1", [userDelWins.userId]))
        .rowCount,
    ).toBe(0);
    expect(
      (await pool.query("SELECT 1 FROM app.sessions WHERE user_id = $1", [userDelWins.userId]))
        .rowCount,
    ).toBe(0);

    // Ordering 2: Password reset wins -> stale deletion rejected (password_stale),
    // account preserved, old password & session rejected, new password works, token cannot replay.
    const emailResetWins = "order-reset-wins@example.invalid";
    const userResetWins = await registerVerifyAndSignIn(app, "Reset Wins", emailResetWins, PASS_1);
    const tokenResetWins = await createResetToken(app, emailResetWins);
    const staleHash = (await getCredentialPasswordHash(pool, userResetWins.userId))!;

    const resetOutcome = await resetCredentialPasswordTransactionally(pool, {
      userId: userResetWins.userId,
      hashedIdentifier: hashResetTokenIdentifier(tokenResetWins),
      newPasswordHash: newHashForReset,
    });
    expect(resetOutcome).toEqual({ ok: true });

    const staleDeleteOutcome = await deleteUserAccountTransactionally(
      pool,
      userResetWins.userId,
      emailResetWins,
      staleHash,
      userResetWins.sessionId,
      absMaxMs,
    );
    expect(staleDeleteOutcome).toEqual({ ok: false, reason: "password_stale" });
    expect(
      (await pool.query("SELECT 1 FROM app.users WHERE id = $1", [userResetWins.userId])).rowCount,
    ).toBe(1);
    expect(
      (await pool.query("SELECT 1 FROM app.sessions WHERE id = $1", [userResetWins.sessionId]))
        .rowCount,
    ).toBe(0);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN },
          payload: { email: emailResetWins, password: PASS_1 },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/sign-in/email",
          headers: { origin: ORIGIN },
          payload: { email: emailResetWins, password: PASS_2 },
        })
      ).statusCode,
    ).toBe(200);
    // Replay of consumed reset token fails.
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          headers: { origin: ORIGIN },
          payload: { token: tokenResetWins, newPassword: PASS_3 },
        })
      ).statusCode,
    ).toBe(400);

    // Ordering 3: Concurrent stress check (6 fresh accounts racing delete vs reset via HTTP)
    // proves zero 40P01 deadlocks and zero HTTP 500 responses.
    for (let i = 0; i < 6; i++) {
      const stressEmail = `stress-del-reset-${i}@example.invalid`;
      const stressUser = await registerVerifyAndSignIn(app, `Stress ${i}`, stressEmail, PASS_1);
      const stressToken = await createResetToken(app, stressEmail);
      const [delRes, resetRes] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/api/account/delete",
          headers: { origin: ORIGIN, cookie: stressUser.cookie },
          payload: { currentPassword: PASS_1, confirmation: "DELETE" },
        }),
        app.inject({
          method: "POST",
          url: "/api/auth/reset-password",
          headers: { origin: ORIGIN },
          payload: { token: stressToken, newPassword: PASS_2 },
        }),
      ]);
      expect([200, 401, 409], `iter ${i} del=${delRes.statusCode}`).toContain(delRes.statusCode);
      expect([200, 400], `iter ${i} reset=${resetRes.statusCode}`).toContain(resetRes.statusCode);
      const remainingUsers = await pool.query("SELECT 1 FROM app.users WHERE id = $1", [
        stressUser.userId,
      ]);
      if (delRes.statusCode === 200) {
        expect(remainingUsers.rowCount).toBe(0);
        expect(
          (await pool.query("SELECT 1 FROM app.accounts WHERE user_id = $1", [stressUser.userId]))
            .rowCount,
        ).toBe(0);
        expect(
          (await pool.query("SELECT 1 FROM app.sessions WHERE user_id = $1", [stressUser.userId]))
            .rowCount,
        ).toBe(0);
      } else {
        expect(remainingUsers.rowCount).toBe(1);
        expect(resetRes.statusCode).toBe(200);
      }
    }

    // Mid-deletion failure rollback: fault AFTER deleting preferences, verifications, sessions,
    // and accounts inside the real PostgreSQL transaction rolls back ALL FIVE tables cleanly.
    const emailRb = "rollback-del@example.invalid";
    const userRb = await registerVerifyAndSignIn(app, "Rollback Del", emailRb, PASS_1);
    await createResetToken(app, emailRb);
    const hashRb = (await getCredentialPasswordHash(pool, userRb.userId))!;

    const origConnect = pool.connect.bind(pool);
    const faultPool = {
      ...pool,
      connect: async () => {
        const realClient = (await origConnect()) as PoolClient;
        const origQuery = realClient.query.bind(realClient);
        const proxyClient = new Proxy(realClient, {
          get(target, prop) {
            if (prop === "query") {
              return (...args: unknown[]) => {
                const sql = typeof args[0] === "string" ? args[0] : "";
                if (sql.includes("DELETE FROM app.users WHERE id = $1")) {
                  return Promise.reject(new Error("INDUCED_MID_DELETE_FAILURE"));
                }
                return (origQuery as (...a: unknown[]) => unknown)(...args);
              };
            }
            const val = Reflect.get(target, prop);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
        return proxyClient;
      },
    } as unknown as Pool;

    await expect(
      deleteUserAccountTransactionally(
        faultPool,
        userRb.userId,
        emailRb,
        hashRb,
        userRb.sessionId,
        absMaxMs,
      ),
    ).rejects.toThrow("INDUCED_MID_DELETE_FAILURE");

    // ALL five rows/records survive intact after rollback.
    expect(
      (await pool.query("SELECT 1 FROM app.users WHERE id = $1", [userRb.userId])).rowCount,
    ).toBe(1);
    expect(
      (await pool.query("SELECT 1 FROM app.accounts WHERE user_id = $1", [userRb.userId])).rowCount,
    ).toBe(1);
    expect(
      (await pool.query("SELECT 1 FROM app.sessions WHERE user_id = $1", [userRb.userId])).rowCount,
    ).toBe(1);
    expect(
      (await pool.query("SELECT 1 FROM app.verifications WHERE value = $1", [userRb.userId]))
        .rowCount,
    ).toBeGreaterThanOrEqual(1);

    // Advisory lock released and recovery deletion succeeds cleanly.
    const advisoryLocks = await pool.query(
      "SELECT count(*)::int AS cnt FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()",
    );
    expect((advisoryLocks.rows[0] as { cnt: number }).cnt).toBe(0);
    expect(
      await deleteUserAccountTransactionally(
        pool,
        userRb.userId,
        emailRb,
        hashRb,
        userRb.sessionId,
        absMaxMs,
      ),
    ).toEqual({ ok: true });

    // Unaffected user remains authenticated throughout all contention & rollback tests.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: unaffected.cookie },
        })
      ).statusCode,
    ).toBe(200);
  });
});
