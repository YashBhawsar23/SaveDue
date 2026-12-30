import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { EXTRACTION_JOB_TYPE } from "@saved-resources/shared/extraction";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  runPreLockedMigrationsDown,
  runPreLockedMigrationsUp,
} from "../../../tests/support/migration-rollback.js";
import {
  assertSameTestDatabaseTarget,
  beginExtractionAttempt,
  checkDatabaseReadiness,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  failJobAttempt,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testWorkerConfig = loadTestWorkerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);
const expectedWorker = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);

const ORIGIN = "http://127.0.0.1:5173";
const PASS_A = "Stage09_Pass_Alpha_#901";
const PASS_B = "Stage09_Pass_Beta_#902";

describe("Stage 09 — secure webpage extraction lifecycle, RLS & worker fencing (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's9-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) {
      return raw.map((c) => String(c).split(";")[0]).join("; ");
    }
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  async function registerVerifySignIn(name: string, email: string, password: string) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(signUp.statusCode).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
    expect(verifyMsg?.actionUrl).toBeTruthy();
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    const verified = await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}`,
    });
    expect([200, 302]).toContain(verified.statusCode);
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = getSetCookie(signIn);
    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    return { cookie, userId: me.json<{ user: { id: string } }>().user.id };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s9-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s9-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s9-worker-test" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });

    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
        LOG_LEVEL: "silent",
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: "s9_extraction_test_secret_with_entropy_123456789",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        AUTH_RATE_LIMIT_ENABLED: "false",
        EMAIL_TRANSPORT: "memory",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
        RESOURCE_RATE_LIMIT_READ_MAX: "200",
      }),
      {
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
      },
    );
    await clearData();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([
          app ? app.close() : Promise.resolve(),
          workerPool ? closeDatabasePool(workerPool) : Promise.resolve(),
        ]);
      },
      destructiveCleanup: clearData,
    });
  });

  it("saves resources save-first, classifies query/sensitive/ineligible URLs, and queues only eligible public URLs", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice S9", "s9-alice-save@example.invalid", PASS_A);

    // Eligible clean URL -> saved 201 immediately + queued extraction.
    const clean = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        url: "https://example.com/postgres-guide",
        title: "My Manual Title",
        description: "My manual desc",
        note: "Super private note canary 777",
      },
    });
    expect(clean.statusCode).toBe(201);
    const cleanBody = clean.json();
    expect(cleanBody.title).toBe("My Manual Title");
    expect(cleanBody.processingStatus).toBe("manual");
    expect(cleanBody.extraction.status).toBe("queued");
    expect(cleanBody.extraction.canRequestExtraction).toBe(false);

    // Query-bearing URL -> STILL saved 201, NOT queued automatically, requires consent!
    const queryUrl = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/article?page=2" },
    });
    expect(queryUrl.statusCode).toBe(201);
    expect(queryUrl.json().extraction.status).toBe("not_requested");
    expect(queryUrl.json().extraction.errorCode).toBe("QUERY_CONSENT_REQUIRED");
    expect(queryUrl.json().extraction.requiresQueryConsent).toBe(true);
    expect(queryUrl.json().extraction.canRequestExtraction).toBe(true);

    // Manual extraction WITHOUT consent -> 422 QUERY_CONSENT_REQUIRED.
    const deniedNoConsent = await app.inject({
      method: "POST",
      url: `/api/resources/${queryUrl.json().id}/extraction`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(deniedNoConsent.statusCode).toBe(422);
    expect(deniedNoConsent.json().error.code).toBe("QUERY_CONSENT_REQUIRED");

    // Manual extraction WITH explicit consent + exact expectedUrl/expectedVersion -> 202 queued!
    const allowedWithConsent = await app.inject({
      method: "POST",
      url: `/api/resources/${queryUrl.json().id}/extraction`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        allowQueryParams: true,
        expectedUrl: queryUrl.json().normalisedUrl,
        expectedVersion: queryUrl.json().version,
      },
    });
    expect(allowedWithConsent.statusCode).toBe(202);
    expect(allowedWithConsent.json().extraction.status).toBe("queued");

    // Stale-tab consent with wrong expectedUrl -> 409 EXTRACTION_URL_MISMATCH!
    const staleConsent = await app.inject({
      method: "POST",
      url: `/api/resources/${queryUrl.json().id}/extraction`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        allowQueryParams: true,
        expectedUrl: "https://example.com/different-url?page=9",
        expectedVersion: queryUrl.json().version,
      },
    });
    expect(staleConsent.statusCode).toBe(409);
    expect(staleConsent.json().error.code).toBe("EXTRACTION_URL_MISMATCH");

    // Sensitive URL -> saved 201, NOT queued, manual extraction rejected EVEN with consent!
    const sensitive = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/doc?token=secret123456" },
    });
    expect(sensitive.statusCode).toBe(201);
    expect(sensitive.json().extraction.errorCode).toBe("URL_SENSITIVE");
    expect(sensitive.json().extraction.canRequestExtraction).toBe(false);

    const sensRetry = await app.inject({
      method: "POST",
      url: `/api/resources/${sensitive.json().id}/extraction`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { allowQueryParams: true },
    });
    expect(sensRetry.statusCode).toBe(422);
    expect(sensRetry.json().error.code).toBe("URL_SENSITIVE");

    // Direct IP literal -> saved 201, NOT queued!
    const ipSave = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "http://127.0.0.1:8080/local" },
    });
    expect(ipSave.statusCode).toBe(201);
    expect(ipSave.json().extraction.errorCode).toBe("URL_INELIGIBLE");
    expect(ipSave.json().extraction.canRequestExtraction).toBe(false);
  });

  it("enforces least-privilege worker columns/RLS, blocks app forgery, preserves manual fields, and isolates User A/B", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice RLS", "s9-alice-rls@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob RLS", "s9-bob-rls@example.invalid", PASS_B);

    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        url: "https://example.com/rls-article",
        title: "Keep Manual Title",
        description: "Keep Manual Description",
        note: "Private note MUST stay hidden from worker",
      },
    });
    const resId = created.json().id as string;

    // App runtime role CANNOT forge trusted extracted_* columns!
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(
          `UPDATE app.resource_extractions SET extracted_title = 'Forged' WHERE user_id = $1 AND resource_id = $2`,
          [alice.userId, resId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // Worker CANNOT read private resource columns (user_title, user_description) or personal_notes!
    await expect(
      workerPool.query("SELECT user_title FROM app.resources LIMIT 1"),
    ).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      workerPool.query("SELECT body FROM app.personal_notes LIMIT 1"),
    ).rejects.toMatchObject({
      code: "42501",
    });
    await expect(workerPool.query("SELECT email FROM app.users LIMIT 1")).rejects.toMatchObject({
      code: "42501",
    });

    // BEFORE claiming a running job, worker sees ZERO rows in app.resources & app.resource_extractions!
    const beforeClaimRes = await workerPool.query("SELECT id FROM app.resources");
    expect(beforeClaimRes.rowCount).toBe(0);
    const beforeClaimExt = await workerPool.query(
      "SELECT resource_id FROM app.resource_extractions",
    );
    expect(beforeClaimExt.rowCount).toBe(0);

    // Claim the extraction job & run begin -> persist!
    const [claimed] = await claimJobs(workerPool, {
      workerId: "w-s9-test",
      batchSize: 1,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    expect(claimed?.resourceId).toBe(resId);
    const fence = { jobId: claimed!.id, leaseToken: claimed!.leaseToken, workerId: "w-s9-test" };

    // While leased, worker sees ONLY the leased resource's allowed columns.
    const whileLeased = await workerPool.query<{ id: string; normalised_url: string }>(
      "SELECT id, normalised_url FROM app.resources",
    );
    expect(whileLeased.rows).toHaveLength(1);
    expect(whileLeased.rows[0]?.id).toBe(resId);

    const start = await beginExtractionAttempt(workerPool, fence, resId, 1);
    expect(start.status).toBe("ready");

    // Stale wrong-generation write MUST fail safely!
    const staleWrite = await persistExtractionResult(workerPool, fence, resId, 999, {
      status: "extracted",
      errorCode: null,
      sourceHost: "example.com",
      httpStatus: 200,
      contentLengthBytes: 512,
      title: "Wrong Gen",
      description: null,
      siteName: null,
      language: "en",
      readableText: "Wrong generation content",
      wordCount: 3,
    });
    expect(staleWrite).toBe(false);

    // Valid write succeeds and completes job.
    const persisted = await persistExtractionResult(workerPool, fence, resId, 1, {
      status: "extracted",
      errorCode: null,
      sourceHost: "example.com",
      httpStatus: 200,
      contentLengthBytes: 1200,
      title: "Machine Extracted Title",
      description: "Machine extracted description",
      siteName: "Example Press",
      language: "en",
      readableText: "Extracted readable article body text safely stored.",
      wordCount: 7,
    });
    expect(persisted).toBe(true);
    expect(await completeJobSucceeded(workerPool, fence)).toBe(true);

    // Alice sees BOTH untouched manual fields AND separate machine-extracted fields!
    const aliceDetail = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: alice.cookie },
    });
    expect(aliceDetail.statusCode).toBe(200);
    const body = aliceDetail.json();
    expect(body.title).toBe("Keep Manual Title");
    expect(body.description).toBe("Keep Manual Description");
    expect(body.note).toBe("Private note MUST stay hidden from worker");
    expect(body.extraction.status).toBe("extracted");
    expect(body.extraction.title).toBe("Machine Extracted Title");
    expect(body.extraction.siteName).toBe("Example Press");

    // Bob CANNOT read or trigger extraction on Alice's resource!
    const bobGet = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: bob.cookie },
    });
    expect(bobGet.statusCode).toBe(404);
    const bobExtract = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/extraction`,
      headers: { origin: ORIGIN, cookie: bob.cookie },
      payload: {},
    });
    expect(bobExtract.statusCode).toBe(404);

    // URL change resets stale extracted metadata cleanly without keeping old page text.
    const patchUrl = await app.inject({
      method: "PATCH",
      url: `/api/resources/${resId}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        expectedVersion: body.version,
        url: "https://example.com/brand-new-article",
      },
    });
    expect(patchUrl.statusCode).toBe(200);
    expect(patchUrl.json().extraction.status).toBe("queued");
    expect(patchUrl.json().extraction.title).toBeNull();
    expect(patchUrl.json().extraction.readableText).toBeNull();
  });

  it("handles deletion races, dead-letter reconciliation, and migration 0009 down/up safely", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Race", "s9-alice-race@example.invalid", PASS_A);

    // Save two resources.
    const rDel = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/delete-during-extract" },
    });
    const delId = rDel.json().id as string;

    const rDead = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/dead-letter-reconcile" },
    });
    const deadId = rDead.json().id as string;

    const claimed = await claimJobs(workerPool, {
      workerId: "w-s9-race",
      batchSize: 2,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const jobDel = claimed.find((j) => j.resourceId === delId)!;
    const jobDead = claimed.find((j) => j.resourceId === deadId)!;

    // Delete resource while extraction job is running -> cascade removes row, late persist fails!
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/resources/${delId}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
    });
    expect(delRes.statusCode).toBe(204);

    const latePersist = await persistExtractionResult(
      workerPool,
      { jobId: jobDel.id, leaseToken: jobDel.leaseToken, workerId: "w-s9-race" },
      delId,
      1,
      {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 100,
        title: "Ghost",
        description: null,
        siteName: null,
        language: "en",
        readableText: "Must never recreate",
        wordCount: 3,
      },
    );
    expect(latePersist).toBe(false);

    // Dead-letter job reconciliation: even if worker died before updating resource_extractions,
    // API projects honest `failed` state instead of stuck `queued`/`processing`!
    await failJobAttempt(workerPool, {
      jobId: jobDead.id,
      leaseToken: jobDead.leaseToken,
      workerId: "w-s9-race",
      errorCode: "TIMEOUT",
      permanent: true,
      retryDelayMs: 0,
    });
    const reconciled = await app.inject({
      method: "GET",
      url: `/api/resources/${deadId}`,
      headers: { cookie: alice.cookie },
    });
    expect(reconciled.statusCode).toBe(200);
    expect(reconciled.json().extraction.status).toBe("failed");
    expect(reconciled.json().extraction.errorCode).toBe("TIMEOUT");

    // Migration 0016 is intentionally forward-only; readiness markers and app.resources rows remain intact.
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    await runPreLockedMigrationsDown({ databaseUrl: testMigrationUrl }, 3);
    try {
      await expect(runMigrationsDown({ databaseUrl: testMigrationUrl }, 1)).rejects.toThrow(
        /forward-only/i,
      );
    } finally {
      await runPreLockedMigrationsUp({ databaseUrl: testMigrationUrl });
    }
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-11" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-10" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-09" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-08" })).toEqual({
      ready: false,
      reason: "migrations_missing",
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });

    const stillExists = await app.inject({
      method: "GET",
      url: `/api/resources/${deadId}`,
      headers: { cookie: alice.cookie },
    });
    expect(stillExists.statusCode).toBe(200);
    expect(stillExists.json().id).toBe(deadId);
    expect(randomUUID()).toBeTruthy();
  });
});
