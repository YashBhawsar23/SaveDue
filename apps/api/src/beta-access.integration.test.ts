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
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter, EmailDeliveryError } from "./email.js";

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
const PASS = "cedar harbor lantern quiet pine";

function extractCookieHeader(setCookies: string | string[] | undefined): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  return list.map((c) => c.split(";")[0]).join("; ");
}

describe("DEPLOY-02 & DEPLOY-05 — restricted beta access and proxy trust (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  const dbGuard = createVerifiedTestDbGuard();

  async function clearData() {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.rate_limits");
    await pool.query("DELETE FROM app.verifications");
    await pool.query("DELETE FROM app.sessions");
    await pool.query("DELETE FROM app.accounts");
    await pool.query("DELETE FROM app.users");
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-beta-int" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-beta-int-mig" },
        ),
      expectedRuntime: expectedTestTarget,
      expectedMigration: expectedMigTarget,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    await clearData();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {},
      destructiveCleanup: clearData,
    });
  });

  async function createBetaApp(
    allowedEmails: string,
    captured: Array<{ to: string; kind: string; actionUrl?: string }>,
    overrides: Partial<NodeJS.ProcessEnv> = {},
  ): Promise<FastifyInstance> {
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: "beta_integration_ephemeral_secret_with_entropy_123456",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      BETA_ALLOWLIST_ENABLED: "true",
      BETA_ALLOWED_EMAILS: allowedEmails,
      AUTH_RATE_LIMIT_ENABLED: "false",
      ...overrides,
    });
    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    return buildApp(cfg, {
      databasePool: pool,
      emailAdapter: {
        ...baseEmail,
        async send(message) {
          captured.push({
            to: message.to,
            kind: message.kind,
            ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
          });
        },
      },
    });
  }

  it("blocks disallowed registration, sign-in, resend, and reset with zero DB rows or emails; allows normalised allowlisted user", async () => {
    await clearData();
    const captured: Array<{ to: string; kind: string; actionUrl?: string }> = [];
    const app = await createBetaApp("  Allowed.User@Example.Invalid ", captured);
    try {
      // Disallowed signup -> generic 200, zero user rows, zero emails.
      const deniedReg = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name: "Blocked", email: "outsider@example.invalid", password: PASS },
      });
      expect(deniedReg.statusCode).toBe(200);
      expect(deniedReg.json().message).toMatch(/restricted to authorised private-beta/i);
      expect(captured).toHaveLength(0);
      const userCount = await pool.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM app.users",
      );
      expect(userCount.rows[0]?.cnt).toBe("0");

      // Disallowed resend & password-reset -> generic 200, zero emails.
      const deniedResend = await app.inject({
        method: "POST",
        url: "/api/auth/send-verification-email",
        headers: { origin: ORIGIN },
        payload: { email: "outsider@example.invalid" },
      });
      expect(deniedResend.statusCode).toBe(200);
      const deniedReset = await app.inject({
        method: "POST",
        url: "/api/auth/request-password-reset",
        headers: { origin: ORIGIN },
        payload: { email: "outsider@example.invalid" },
      });
      expect(deniedReset.statusCode).toBe(200);
      expect(captured).toHaveLength(0);

      // Disallowed sign-in -> generic 401.
      const deniedSignIn = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email: "outsider@example.invalid", password: PASS },
      });
      expect(deniedSignIn.statusCode).toBe(401);

      // Allowed registration with different casing & whitespace succeeds!
      const okReg = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: {
          name: "Allowed Tester",
          email: "  ALLOWED.user@example.invalid ",
          password: PASS,
        },
      });
      expect(okReg.statusCode).toBe(200);
      expect(okReg.json()).toEqual(deniedReg.json()); // duplicate/allowlist parity
      expect(captured).toHaveLength(1);
      expect(captured[0]?.kind).toBe("email_verification");

      const token = new URL(captured[0]!.actionUrl!).searchParams.get("token")!;
      const verify = await app.inject({
        method: "GET",
        url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`,
      });
      expect(verify.statusCode).toBe(302);

      // Duplicate allowed signup returns identical generic response (masks existing account).
      const dupReg = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: {
          name: "Allowed Tester",
          email: "allowed.user@example.invalid",
          password: PASS,
        },
      });
      expect(dupReg.statusCode).toBe(200);
      expect(dupReg.json()).toEqual(deniedReg.json());

      // Sign in as allowed user.
      const signIn = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email: "allowed.user@example.invalid", password: PASS },
      });
      expect(signIn.statusCode).toBe(200);
      const cookie = extractCookieHeader(signIn.headers["set-cookie"]);
      expect(
        (await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).statusCode,
      ).toBe(200);

      // Now mount a new app instance where that user was REMOVED from the allowlist:
      // existing session must be revoked & blocked with 403 BETA_ACCESS_RESTRICTED,
      // while sign-out still succeeds cleanly.
      const revokedApp = await createBetaApp("other-beta@example.invalid", captured);
      try {
        const meBlocked = await revokedApp.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie },
        });
        expect(meBlocked.statusCode).toBe(403);
        expect(meBlocked.json().error.code).toBe("BETA_ACCESS_RESTRICTED");

        // Reusing cookie after revocation -> 401.
        const afterRevoke = await revokedApp.inject({
          method: "GET",
          url: "/api/resources",
          headers: { cookie },
        });
        expect(afterRevoke.statusCode).toBe(401);

        const signOutOk = await revokedApp.inject({
          method: "POST",
          url: "/api/auth/sign-out",
          headers: { origin: ORIGIN, cookie },
        });
        expect(signOutOk.statusCode).toBe(200);
      } finally {
        await revokedApp.close();
      }
    } finally {
      await app.close();
    }
  });

  it("keeps committed password change at 200 (notificationSent: false) when provider email fails, and prevents spoofed X-Forwarded-For rate-limit bypass", async () => {
    await clearData();
    const captured: Array<{ to: string; kind: string; actionUrl?: string }> = [];
    const cfg = loadApiConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: "beta_pw_rl_ephemeral_secret_with_entropy_12345678",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      AUTH_TRUST_PROXY: "false",
      AUTH_RATE_LIMIT_ENABLED: "true",
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "2",
      AUTH_RATE_LIMIT_WINDOW_SECONDS: "60",
    });
    const app = await buildApp(cfg, {
      databasePool: pool,
      emailAdapter: {
        mode: "brevo",
        async send(message) {
          if (message.kind === "password_changed") {
            throw new EmailDeliveryError("rate_limited", 429);
          }
          captured.push({
            to: message.to,
            kind: message.kind,
            ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
          });
        },
      },
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name: "PW User", email: "pw-beta@example.invalid", password: PASS },
      });
      const token = new URL(captured[0]!.actionUrl!).searchParams.get("token")!;
      await app.inject({
        method: "GET",
        url: `/api/auth/verify-email?token=${encodeURIComponent(token)}`,
      });
      const signIn = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email: "pw-beta@example.invalid", password: PASS },
      });
      const cookie = extractCookieHeader(signIn.headers["set-cookie"]);

      // Password change succeeds with 200 and notificationSent: false despite provider 429.
      const changeRes = await app.inject({
        method: "POST",
        url: "/api/account/password",
        headers: { origin: ORIGIN, cookie },
        payload: {
          currentPassword: PASS,
          newPassword: "amber meadow compass silver rain",
        },
      });
      expect(changeRes.statusCode).toBe(200);
      expect(changeRes.json()).toEqual({ status: "ok", notificationSent: false });

      // Spoofed X-Forwarded-For headers MUST NOT bypass IP rate limit when AUTH_TRUST_PROXY=false.
      const rl1 = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.1" },
        payload: { email: "rl-a@example.invalid", password: PASS },
      });
      expect(rl1.statusCode).toBe(401);
      const rl2 = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.2" },
        payload: { email: "rl-b@example.invalid", password: PASS },
      });
      expect(rl2.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
