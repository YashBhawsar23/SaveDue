import { randomBytes } from "node:crypto";
import {
  assertSameTestDatabaseTarget,
  buildRateLimitKey,
  checkAndIncrementRateLimit,
  cleanupExpiredAuthRecords,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadApiConfig, type ApiConfig } from "./config.js";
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

const PASS_A = "maple river lantern quiet cloud";
const PASS_A_NEW = "amber cedar horizon silver stone";
const PASS_B = "copper orchard velvet compass rain";

let pool: Pool;
let app: FastifyInstance;
let emailAdapter: MemoryEmailAdapter;
let apiConfig: ApiConfig;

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
  // user_preferences cascades from app.users under migration owner or via DELETE on users.
  await pool.query("DELETE FROM app.users");
}

async function registerAndVerify(name: string, email: string, password: string): Promise<string> {
  const reg = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: ORIGIN },
    payload: { name, email, password },
  });
  expect(reg.statusCode).toBe(200);
  expect(reg.body).not.toContain("token");

  const msg = emailAdapter.getLatestFor(email, "email_verification");
  expect(msg?.actionUrl).toBeTruthy();
  expect(msg?.html).toContain("#2441d5");
  expect(msg?.html).toContain("#fdf5e9");
  expect(msg?.html).toContain("Verification link");
  // Sensitive verification URL must NOT appear as an HTML anchor or navigable attribute.
  expect(msg?.html).not.toMatch(/<a\b/i);
  expect(msg?.html).not.toMatch(/(?:href|src|action|formaction)\s*=\s*["'][^"']*verify-email/i);
  expect(msg?.html).toContain(msg!.actionUrl!.replaceAll("&", "&amp;"));
  expect(msg?.html?.toLowerCase()).not.toContain("unsubscribe");
  expect(msg?.text).toContain(msg!.actionUrl!);
  expect(msg?.text.toLowerCase()).not.toContain("unsubscribe");

  const verifyUrl = new URL(msg!.actionUrl!);
  const verifyRes = await app.inject({
    method: "GET",
    url: `${verifyUrl.pathname}${verifyUrl.search}`,
    headers: { host: "evil-spoof.invalid" },
  });
  expect([200, 302]).toContain(verifyRes.statusCode);
  if (verifyRes.statusCode === 302) {
    expect(verifyRes.headers.location).toMatch(/^http:\/\/127\.0\.0\.1:5173\/verify-email/);
  }
  // Auto sign-in after verification must remain disabled (no session cookie set).
  expect(extractCookieHeader(verifyRes.headers["set-cookie"])).toBe("");

  return msg!.actionUrl!;
}

async function signInAndGetCookie(email: string, password: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: ORIGIN },
    payload: { email, password },
  });
  return {
    res,
    cookie: extractCookieHeader(res.headers["set-cookie"]),
  };
}

const dbGuard = createVerifiedTestDbGuard();

beforeAll(async () => {
  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-auth-int" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-auth-int-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;

  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  emailAdapter = new MemoryEmailAdapter();
  apiConfig = loadApiConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    BETTER_AUTH_SECRET: TEST_SECRET,
    APP_PUBLIC_ORIGIN: ORIGIN,
    API_PUBLIC_ORIGIN: ORIGIN,
    EMAIL_TRANSPORT: "memory",
    AUTH_RATE_LIMIT_ENABLED: "true",
    AUTH_RATE_LIMIT_SIGN_IN_MAX: "25",
    AUTH_RATE_LIMIT_REGISTER_MAX: "25",
    AUTH_RATE_LIMIT_EMAIL_MAX: "3",
    PASSWORD_RESET_EXPIRES_IN_SECONDS: "1800",
  });

  app = await buildApp(apiConfig, {
    logger: false,
    databasePool: pool,
    emailAdapter,
  });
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

describe("Stage 03 authentication lifecycle & security (real PostgreSQL 18.6)", () => {
  it("supports registration, email normalization, duplicate masking, unverified blocking, verification & replay safety", async () => {
    const email = "alice.stage03@example.invalid";

    // Rejects weak/short passwords cleanly.
    const weak = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Alice", email, password: "short" },
    });
    expect(weak.statusCode).toBe(400);

    // Register with mixed-case / whitespace email.
    const verifyUrlStr = await registerAndVerify(
      "  Alice Example  ",
      `  ${email.toUpperCase()}  `,
      PASS_A,
    );

    // Duplicate registration returns identical generic 200 (no account enumeration).
    const dup = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Alice Duplicate", email, password: PASS_A },
    });
    expect(dup.statusCode).toBe(200);
    expect(dup.json()).toEqual({
      status: true,
      message:
        "Check your inbox for a verification link to activate your account. If an account already exists for this email address, try signing in or resetting your password.",
    });

    // Only one normalized row exists in app.users.
    const userRows = await pool.query<{ email: string }>("SELECT email FROM app.users");
    expect(userRows.rows).toEqual([{ email }]);

    // Password is scrypt-hashed in DB (never plaintext).
    const acctRows = await pool.query<{ password: string }>(
      "SELECT password FROM app.accounts WHERE provider_id = 'credential'",
    );
    expect(acctRows.rows[0]?.password).toMatch(
      /^scrypt\$n=32768,r=8,p=3\$[0-9a-f]{32}\$[0-9a-f]{128}$/,
    );
    expect(acctRows.rows[0]?.password).not.toContain(PASS_A);

    // Replaying the verification link does not create a session.
    const verifyUrl = new URL(verifyUrlStr);
    const replay = await app.inject({
      method: "GET",
      url: `${verifyUrl.pathname}${verifyUrl.search}`,
    });
    expect(extractCookieHeader(replay.headers["set-cookie"])).toBe("");
  });

  it("blocks unverified sign-in, supports concurrent registrations safely, and verifies resend rate limit", async () => {
    const email = "bob.unverified@example.invalid";

    // Concurrent registration attempts produce strictly one DB row.
    const [r1, r2] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name: "Bob", email, password: PASS_B },
      }),
      app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name: "Bob", email: email.toUpperCase(), password: PASS_B },
      }),
    ]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    const countRes = await pool.query<{ count: string }>("SELECT count(*) FROM app.users");
    expect(Number(countRes.rows[0]?.count)).toBe(1);

    // Unverified sign-in denied.
    const { res: blockedLogin, cookie } = await signInAndGetCookie(email, PASS_B);
    expect(blockedLogin.statusCode).toBe(403);
    expect(cookie).toBe("");

    // Resend verification rate limit enforces AUTH_RATE_LIMIT_EMAIL_MAX=3.
    for (let i = 0; i < 3; i++) {
      const resend = await app.inject({
        method: "POST",
        url: "/api/auth/send-verification-email",
        headers: { origin: ORIGIN },
        payload: { email },
      });
      expect(resend.statusCode).toBe(200);
    }
    const throttled = await app.inject({
      method: "POST",
      url: "/api/auth/send-verification-email",
      headers: { origin: ORIGIN },
      payload: { email },
    });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.headers["retry-after"]).toBeTruthy();
  });

  it("handles sign-in, cookie attributes, logout replay denial, multi-session listing & revocation", async () => {
    const email = "sessions@example.invalid";
    await registerAndVerify("Session User", email, PASS_A);

    // Invalid password and unknown email both return 401.
    const badPw = await signInAndGetCookie(email, "wrong password long enough");
    const unknown = await signInAndGetCookie("nobody@example.invalid", PASS_A);
    expect(badPw.res.statusCode).toBe(401);
    expect(unknown.res.statusCode).toBe(401);

    // Two independent sessions.
    const s1 = await signInAndGetCookie(email, PASS_A);
    const s2 = await signInAndGetCookie(email, PASS_A);
    expect(s1.res.statusCode).toBe(200);
    expect(s2.res.statusCode).toBe(200);
    expect(s1.res.body).not.toContain("token");

    // Cookie flags include HttpOnly and SameSite=Lax.
    const rawSetCookie = Array.isArray(s1.res.headers["set-cookie"])
      ? s1.res.headers["set-cookie"].join(";")
      : String(s1.res.headers["set-cookie"]);
    expect(rawSetCookie).toMatch(/HttpOnly/i);
    expect(rawSetCookie).toMatch(/SameSite=Lax/i);

    // Listing returns 2 safe sessions with NO raw token field.
    const list = await app.inject({
      method: "GET",
      url: "/api/sessions",
      headers: { cookie: s1.cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain("token");
    const sessions = list.json<{ sessions: Array<{ id: string; isCurrent: boolean }> }>().sessions;
    expect(sessions).toHaveLength(2);
    const other = sessions.find((s) => !s.isCurrent)!;

    // Revoking other session immediately blocks s2 while s1 stays valid.
    const revoke = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${other.id}`,
      headers: { origin: ORIGIN, cookie: s1.cookie },
    });
    expect(revoke.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s2.cookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s1.cookie } }))
        .statusCode,
    ).toBe(200);

    // Sign-out invalidates s1 server-side (replaying cookie returns 401).
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { origin: ORIGIN, cookie: s1.cookie },
      payload: {},
    });
    expect(out.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s1.cookie } }))
        .statusCode,
    ).toBe(401);
  });

  it("supports forgot-password, hashed reset tokens, concurrent replay protection, and full session invalidation", async () => {
    const email = "reset@example.invalid";
    await registerAndVerify("Reset User", email, PASS_A);
    const s1 = await signInAndGetCookie(email, PASS_A);
    expect(s1.res.statusCode).toBe(200);

    // Known and unknown requests return identical 200 generic message.
    const knownReq = await app.inject({
      method: "POST",
      url: "/api/auth/request-password-reset",
      headers: { origin: ORIGIN },
      payload: { email },
    });
    const unknownReq = await app.inject({
      method: "POST",
      url: "/api/auth/request-password-reset",
      headers: { origin: ORIGIN },
      payload: { email: "does-not-exist@example.invalid" },
    });
    expect(knownReq.statusCode).toBe(200);
    expect(unknownReq.statusCode).toBe(200);
    expect(knownReq.json()).toEqual(unknownReq.json());

    const resetMsg = emailAdapter.getLatestFor(email, "password_reset");
    expect(resetMsg?.actionUrl).toBeTruthy();
    expect(resetMsg?.html).toContain("#2441d5");
    expect(resetMsg?.html).toContain("Password reset link");
    expect(resetMsg?.html).toContain("30 minutes");
    // Sensitive reset URL must NOT appear as an HTML anchor or navigable attribute.
    expect(resetMsg?.html).not.toMatch(/<a\b/i);
    expect(resetMsg?.html).not.toMatch(
      /(?:href|src|action|formaction)\s*=\s*["'][^"']*reset-password/i,
    );
    expect(resetMsg?.html).toContain(resetMsg!.actionUrl!.replaceAll("&", "&amp;"));
    expect(resetMsg?.html?.toLowerCase()).not.toContain("unsubscribe");
    expect(resetMsg?.text).toContain(resetMsg!.actionUrl!);
    expect(resetMsg?.text.toLowerCase()).not.toContain("unsubscribe");

    // Extract token from callback URL path `/api/auth/reset-password/<token>`.
    const resetPath = new URL(resetMsg!.actionUrl!).pathname;
    const rawToken = resetPath.split("/").pop()!;
    expect(rawToken.length).toBeGreaterThan(10);

    // Raw reset token must NOT appear plaintext in app.verifications (storeIdentifier: "hashed").
    const verRows = await pool.query<{ identifier: string }>(
      "SELECT identifier FROM app.verifications",
    );
    expect(verRows.rows.length).toBeGreaterThan(0);
    expect(verRows.rows.every((r) => !r.identifier.includes(rawToken))).toBe(true);

    // Concurrent reset consumption: strictly one succeeds.
    const [c1, c2] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        headers: { origin: ORIGIN },
        payload: { token: rawToken, newPassword: PASS_A_NEW },
      }),
      app.inject({
        method: "POST",
        url: "/api/auth/reset-password",
        headers: { origin: ORIGIN },
        payload: { token: rawToken, newPassword: PASS_A_NEW },
      }),
    ]);
    const statuses = [c1.statusCode, c2.statusCode].sort();
    expect(statuses).toEqual([200, 400]);

    // Old session invalidated, no auto-login cookie issued, old password fails, new password works.
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s1.cookie } }))
        .statusCode,
    ).toBe(401);
    expect((await signInAndGetCookie(email, PASS_A)).res.statusCode).toBe(401);
    expect((await signInAndGetCookie(email, PASS_A_NEW)).res.statusCode).toBe(200);
  });

  it("enforces password change verification and revokes all other sessions", async () => {
    const email = "pwchange@example.invalid";
    await registerAndVerify("PW User", email, PASS_A);
    const s1 = await signInAndGetCookie(email, PASS_A);
    const s2 = await signInAndGetCookie(email, PASS_A);

    const bad = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: s1.cookie },
      payload: { currentPassword: "wrong password long enough", newPassword: PASS_A_NEW },
    });
    expect(bad.statusCode).toBe(400);

    const ok = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: s1.cookie },
      payload: { currentPassword: PASS_A, newPassword: PASS_A_NEW },
    });
    expect(ok.statusCode).toBe(200);

    // Other session immediately invalidated; current stays valid.
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s2.cookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: s1.cookie } }))
        .statusCode,
    ).toBe(200);
    expect((await signInAndGetCookie(email, PASS_A)).res.statusCode).toBe(401);
    expect((await signInAndGetCookie(email, PASS_A_NEW)).res.statusCode).toBe(200);
  });

  it("enforces complete cross-account isolation matrix (User A vs User B) and PostgreSQL RLS without pool leakage", async () => {
    const emailA = "user-a@example.invalid";
    const emailB = "user-b@example.invalid";
    await registerAndVerify("User A", emailA, PASS_A);
    await registerAndVerify("User B", emailB, PASS_B);

    const sA = await signInAndGetCookie(emailA, PASS_A);
    const sB = await signInAndGetCookie(emailB, PASS_B);

    const meA = (
      await app.inject({ method: "GET", url: "/api/me", headers: { cookie: sA.cookie } })
    ).json<{
      user: { id: string };
      session: { id: string };
    }>();
    const meB = (
      await app.inject({ method: "GET", url: "/api/me", headers: { cookie: sB.cookie } })
    ).json<{
      user: { id: string };
      session: { id: string };
    }>();

    // Update preferences independently.
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/me",
          headers: { origin: ORIGIN, cookie: sA.cookie },
          payload: { name: "Alice Updated", timezone: "Asia/Kolkata" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/me",
          headers: { origin: ORIGIN, cookie: sB.cookie },
          payload: { name: "Bob Updated", timezone: "America/New_York" },
        })
      ).statusCode,
    ).toBe(200);

    // Rejects mass-assignment of email / emailVerified / userId / id / role.
    for (const forbidden of [
      { email: "hacked@example.invalid" },
      { emailVerified: true },
      { userId: meB.user.id },
      { id: meB.user.id },
      { role: "admin" },
    ]) {
      const bad = await app.inject({
        method: "PATCH",
        url: "/api/me",
        headers: { origin: ORIGIN, cookie: sA.cookie },
        payload: forbidden,
      });
      expect(bad.statusCode).toBe(400);
    }

    // A cannot revoke B's session.
    const revokeB = await app.inject({
      method: "DELETE",
      url: `/api/sessions/${meB.session.id}`,
      headers: { origin: ORIGIN, cookie: sA.cookie },
    });
    expect(revokeB.statusCode).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: sB.cookie } }))
        .statusCode,
    ).toBe(200);

    // Direct RLS verification using actual restricted runtime role (`saved_resources_test_app`).
    const unsetRead = await pool.query("SELECT * FROM app.user_preferences");
    expect(unsetRead.rows).toHaveLength(0);
    await expect(
      pool.query("INSERT INTO app.user_preferences (user_id, timezone) VALUES ($1, 'UTC')", [
        meA.user.id,
      ]),
    ).rejects.toMatchObject({ code: "42501" });

    // Pooled connection reuse must not leak User A's identity context to User B or unset context.
    const singlePool = createDatabasePool(
      { ...testDbConfig, max: 1 },
      { applicationName: "sr-rls-leak-test" },
    );
    try {
      const rA = await withUserTransaction(singlePool, meA.user.id, async (tx) => {
        const pid = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
          .pid;
        const rows = (
          await tx.query<{ user_id: string; timezone: string }>(
            "SELECT user_id, timezone FROM app.user_preferences",
          )
        ).rows;
        return { pid, rows };
      });
      expect(rA.rows).toEqual([{ user_id: meA.user.id, timezone: "Asia/Kolkata" }]);

      const rB = await withUserTransaction(singlePool, meB.user.id, async (tx) => {
        const pid = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
          .pid;
        const rows = (
          await tx.query<{ user_id: string; timezone: string }>(
            "SELECT user_id, timezone FROM app.user_preferences",
          )
        ).rows;
        return { pid, rows };
      });
      expect(rB.pid).toBe(rA.pid); // Same pooled backend connection reused!
      expect(rB.rows).toEqual([{ user_id: meB.user.id, timezone: "America/New_York" }]);

      const afterUnset = await singlePool.query("SELECT * FROM app.user_preferences");
      expect(afterUnset.rows).toHaveLength(0);
    } finally {
      await closeDatabasePool(singlePool);
    }

    // Wrong password / missing DELETE confirmation cannot delete account.
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/account/delete",
          headers: { origin: ORIGIN, cookie: sA.cookie },
          payload: { currentPassword: "wrong password long enough", confirmation: "DELETE" },
        })
      ).statusCode,
    ).toBe(400);

    // Deleting User A removes A's rows and preserves User B untouched.
    const delA = await app.inject({
      method: "POST",
      url: "/api/account/delete",
      headers: { origin: ORIGIN, cookie: sA.cookie },
      payload: { currentPassword: PASS_A, confirmation: "DELETE" },
    });
    expect(delA.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: sA.cookie } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/me", headers: { cookie: sB.cookie } }))
        .statusCode,
    ).toBe(200);
  });

  it("blocks disabled native Better Auth routes, untrusted origins, and enforces atomic DB rate limits", async () => {
    for (const disabled of [
      "/api/auth/get-session",
      "/api/auth/list-sessions",
      "/api/auth/delete-user",
      "/api/auth/update-user",
      "/api/auth/change-email",
      "/api/auth/change-password",
    ]) {
      const res = await app.inject({
        method: "POST",
        url: disabled,
        headers: { origin: ORIGIN },
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    }

    const csrf = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "https://evil.invalid" },
      payload: { email: "a@example.invalid", password: PASS_A },
    });
    expect(csrf.statusCode).toBe(403);

    // Direct concurrency test of PostgreSQL atomic rate limiter.
    const key = buildRateLimitKey("test-atomic", "user-x");
    const decisions = await Promise.all(
      Array.from({ length: 6 }, () =>
        checkAndIncrementRateLimit(pool, key, { windowSeconds: 60, max: 3 }),
      ),
    );
    expect(decisions.filter((d) => d.allowed)).toHaveLength(3);
    expect(decisions.filter((d) => !d.allowed)).toHaveLength(3);

    const cleanup = await cleanupExpiredAuthRecords(
      pool,
      apiConfig.SESSION_ABSOLUTE_MAX_SECONDS * 1000,
    );
    expect(cleanup.deletedSessions).toBeGreaterThanOrEqual(0);
  });

  it("enforces the revised 10-character minimum password policy across register, sign-in, reset, and change without locking out longer passwords", async () => {
    const email10 = "tenchar@example.invalid";
    const emailLong = "longexisting@example.invalid";
    const pw9 = "maple1234"; // 9 chars -> rejected
    const pw10Reg = "maple12345"; // 10 chars -> accepted
    const pw10Reset = "cedar67890"; // 10 chars -> accepted
    const pw10Change = "birch24680"; // 10 chars -> accepted
    const blocked = "password12345678"; // 16 chars, in COMMON_WEAK_PASSWORDS

    // Direct API bypass: 9-char and blocked common passwords rejected on registration.
    const reg9 = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Nine", email: email10, password: pw9 },
    });
    expect(reg9.statusCode).toBe(400);
    expect(reg9.json().error.message).toBe("Password must be at least 10 characters long.");

    const regBlocked = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name: "Blocked", email: email10, password: blocked },
    });
    expect(regBlocked.statusCode).toBe(400);
    expect(regBlocked.json().error.message).toMatch(/too common/i);

    // Valid 10-character password succeeds on registration & verification.
    await registerAndVerify("Ten User", email10, pw10Reg);
    // Existing longer password continues to register/sign in normally.
    await registerAndVerify("Long User", emailLong, PASS_A);
    expect((await signInAndGetCookie(emailLong, PASS_A)).res.statusCode).toBe(200);

    // Sign-in works for the 10-char password and rejects incorrect password.
    expect((await signInAndGetCookie(email10, "wrongpass1")).res.statusCode).toBe(401);
    const s1 = await signInAndGetCookie(email10, pw10Reg);
    const s2 = await signInAndGetCookie(email10, pw10Reg);
    expect(s1.res.statusCode).toBe(200);
    expect(s2.res.statusCode).toBe(200);

    // Password reset: 9-char rejected, valid 10-char succeeds, old password fails, consumed token rejected.
    await app.inject({
      method: "POST",
      url: "/api/auth/request-password-reset",
      headers: { origin: ORIGIN },
      payload: { email: email10, redirectTo: "/reset-password" },
    });
    const resetMsg = emailAdapter.getLatestFor(email10, "password_reset");
    const rawToken = new URL(resetMsg!.actionUrl!).pathname.split("/").pop()!;

    const reset9 = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { origin: ORIGIN },
      payload: { token: rawToken, newPassword: pw9 },
    });
    expect(reset9.statusCode).toBe(400);
    expect(reset9.json().error.message).toBe("Password must be at least 10 characters long.");

    const reset10 = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { origin: ORIGIN },
      payload: { token: rawToken, newPassword: pw10Reset },
    });
    expect(reset10.statusCode).toBe(200);

    // Replaying consumed token fails; old password fails; new 10-char password authenticates.
    const replay = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { origin: ORIGIN },
      payload: { token: rawToken, newPassword: pw10Change },
    });
    expect(replay.statusCode).toBe(400);
    expect((await signInAndGetCookie(email10, pw10Reg)).res.statusCode).toBe(401);

    const sAfterReset1 = await signInAndGetCookie(email10, pw10Reset);
    const sAfterReset2 = await signInAndGetCookie(email10, pw10Reset);
    expect(sAfterReset1.res.statusCode).toBe(200);
    expect(sAfterReset2.res.statusCode).toBe(200);

    // Password change: 9-char rejected (redacted details on sensitive route), wrong current rejected, valid 10-char succeeds & revokes other sessions.
    const change9 = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: sAfterReset1.cookie },
      payload: { currentPassword: pw10Reset, newPassword: pw9 },
    });
    expect(change9.statusCode).toBe(400);
    expect(change9.json().error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      details: [],
    });

    const changeBadCur = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: sAfterReset1.cookie },
      payload: { currentPassword: "wrongpass1", newPassword: pw10Change },
    });
    expect(changeBadCur.statusCode).toBe(400);

    const change10 = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: sAfterReset1.cookie },
      payload: { currentPassword: pw10Reset, newPassword: pw10Change },
    });
    expect(change10.statusCode).toBe(200);
    expect(emailAdapter.getLatestFor(email10, "password_changed")).toBeDefined();

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: sAfterReset2.cookie },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/me",
          headers: { cookie: sAfterReset1.cookie },
        })
      ).statusCode,
    ).toBe(200);
    expect((await signInAndGetCookie(email10, pw10Reset)).res.statusCode).toBe(401);
    expect((await signInAndGetCookie(email10, pw10Change)).res.statusCode).toBe(200);

    // Expired reset token remains rejected even with a valid 10-character password.
    await app.inject({
      method: "POST",
      url: "/api/auth/request-password-reset",
      headers: { origin: ORIGIN },
      payload: { email: email10, redirectTo: "/reset-password" },
    });
    const expMsg = emailAdapter.getLatestFor(email10, "password_reset");
    const expToken = new URL(expMsg!.actionUrl!).pathname.split("/").pop()!;
    await pool.query(
      "UPDATE app.verifications SET expires_at = now() - interval '2 minutes' WHERE identifier LIKE 'reset-password%' OR expires_at > now()",
    );
    const expRes = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { origin: ORIGIN },
      payload: { token: expToken, newPassword: "hazel13579" },
    });
    expect(expRes.statusCode).toBe(400);
    expect((await signInAndGetCookie(email10, pw10Change)).res.statusCode).toBe(200);

    // Expanded weak-password blocklist enforced server-side across register, reset, and change.
    for (const weakPw of [
      "1234567890",
      "abcdefghij",
      "password123",
      "Password123",
      "qwerty12345",
      "12345678901234",
      "SaveDue2026",
    ]) {
      const regWeak = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name: "Weak", email: "weakblock@example.invalid", password: weakPw },
      });
      expect(regWeak.statusCode, `register ${weakPw}`).toBe(400);
      expect(regWeak.json().error.message).toMatch(/too common/i);
    }

    await app.inject({
      method: "POST",
      url: "/api/auth/request-password-reset",
      headers: { origin: ORIGIN },
      payload: { email: email10, redirectTo: "/reset-password" },
    });
    const weakResetMsg = emailAdapter.getLatestFor(email10, "password_reset");
    const weakResetToken = new URL(weakResetMsg!.actionUrl!).pathname.split("/").pop()!;
    const resetWeak = await app.inject({
      method: "POST",
      url: "/api/auth/reset-password",
      headers: { origin: ORIGIN },
      payload: { token: weakResetToken, newPassword: "Qwerty12345" },
    });
    expect(resetWeak.statusCode).toBe(400);
    expect(resetWeak.json().error.message).toMatch(/too common/i);

    const changeWeak = await app.inject({
      method: "POST",
      url: "/api/account/password",
      headers: { origin: ORIGIN, cookie: sAfterReset1.cookie },
      payload: { currentPassword: pw10Change, newPassword: "password123" },
    });
    expect(changeWeak.statusCode).toBe(400);
    expect(changeWeak.json().error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      details: [],
    });

    // Existing credentials continue signing in cleanly.
    expect((await signInAndGetCookie(email10, pw10Change)).res.statusCode).toBe(200);
    expect((await signInAndGetCookie(emailLong, PASS_A)).res.statusCode).toBe(200);
  }, 60_000);
});
