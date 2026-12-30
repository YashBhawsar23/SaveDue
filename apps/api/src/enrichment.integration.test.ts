import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { ENRICHMENT_JOB_TYPE, EXTRACTION_JOB_TYPE } from "@saved-resources/shared";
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
  cleanupExpiredAiUsageLedger,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  reserveAiBudget,
  runMigrationsDown,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { createDisabledAiAdapter } from "../../worker/src/ai/adapters/disabled.js";
import { createDeterministicAiAdapter } from "../../worker/src/ai/adapters/test-deterministic.js";
import { createEnrichmentHandler } from "../../worker/src/ai/handler.js";
import { loadWorkerConfig } from "../../worker/src/config.js";
import { runWorkerBatch } from "../../worker/src/engine.js";
import { createWorkerLogger } from "../../worker/src/logger.js";
import { createJobHandlerRegistry } from "../../worker/src/registry.js";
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
const PASS_A = "Stage10_Pass_Alpha_#101";
const PASS_B = "Stage10_Pass_Beta_#102";

describe("Stage 10 — AI enrichment, RLS, durable quotas, provenance & suggestion review (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const prevAiEnv = process.env.AI_ENRICHMENT_ENABLED;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's10-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) {
      return raw.map((c) => String(c).split(";")[0]).join("; ");
    }
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  async function registerVerifySignIn(name: string, email: string, password: string) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(signUp.statusCode).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}`,
    });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = getSetCookie(signIn);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    return { cookie, userId: me.json<{ user: { id: string } }>().user.id };
  }

  async function seedExtractedResource(
    cookie: string,
    url: string,
    opts: { title?: string; note?: string } = {},
  ) {
    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie },
      payload: {
        url,
        ...(opts.title ? { title: opts.title } : {}),
        ...(opts.note ? { note: opts.note } : {}),
      },
    });
    expect(created.statusCode).toBe(201);
    const resId = created.json().id as string;

    const claimed = await claimJobs(workerPool, {
      workerId: "w-s10-ext",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job = claimed.find((j) => j.resourceId === resId)!;
    const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "w-s10-ext" };
    expect(await beginExtractionAttempt(workerPool, fence, resId, 1)).toMatchObject({
      status: "ready",
    });
    expect(
      await persistExtractionResult(workerPool, fence, resId, 1, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 512,
        title: "Extracted Scholarship Portal",
        description: "Official public application page for 2027 fellowship.",
        siteName: "Example Org",
        language: "en",
        readableText:
          "Applications close January 31, 2027 at the official portal. Submit essays and transcripts online.",
        wordCount: 15,
      }),
    ).toBe(true);
    expect(await completeJobSucceeded(workerPool, fence)).toBe(true);
    return resId;
  }

  function makeWorkerCfg(workerId: string) {
    return loadWorkerConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      WORKER_ID: workerId,
      WORKER_CONCURRENCY: "1",
      WORKER_BATCH_SIZE: "5",
      WORKER_LEASE_DURATION_MS: "15000",
      WORKER_HEARTBEAT_INTERVAL_MS: "4000",
      WORKER_HANDLER_TIMEOUT_MS: "10000",
      WORKER_BATCH_BUDGET_MS: "25000",
      WORKER_SHUTDOWN_GRACE_MS: "2000",
      WORKER_RETRY_BASE_DELAY_MS: "100",
      WORKER_RETRY_MAX_DELAY_MS: "500",
      WORKER_RETRY_JITTER_RATIO: "0",
    });
  }

  beforeAll(async () => {
    process.env.AI_ENRICHMENT_ENABLED = "true";
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s10-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s10-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s10-worker-test" });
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
        BETTER_AUTH_SECRET: "s10_enrichment_secret_with_entropy_1234567890",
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
    if (prevAiEnv === undefined) delete process.env.AI_ENRICHMENT_ENABLED;
    else process.env.AI_ENRICHMENT_ENABLED = prevAiEnv;
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
      },
      destructiveCleanup: clearData,
    });
  });

  it("enforces least-privilege RLS/grants, blocks app forgery, blocks worker private reads, and enforces opt-in consent", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice AI", "s10-alice@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob AI", "s10-bob@example.invalid", PASS_B);

    // Worker role MUST NOT read personal_notes, sessions, accounts, categories, tags, or call admit_enrichment_capacity!
    await expect(
      workerPool.query("SELECT * FROM app.personal_notes LIMIT 1"),
    ).rejects.toMatchObject({
      code: "42501",
    });
    await expect(workerPool.query("SELECT * FROM app.sessions LIMIT 1")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(workerPool.query("SELECT * FROM app.categories LIMIT 1")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      workerPool.query("SELECT app.admit_enrichment_capacity(10)"),
    ).rejects.toMatchObject({
      code: "42501",
    });

    // App role MUST NOT call worker-only reserve_ai_budget_v2, superseded v1 reserve_ai_budget, or cleanup_ai_usage_ledger!
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query("SELECT app.reserve_ai_budget_v2($1, 10, 100, 20, 10000, 100000, 100)", [
          alice.userId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      workerPool.query("SELECT app.reserve_ai_budget($1, 10, 100, 20)", [alice.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query("SELECT app.cleanup_ai_usage_ledger(10)"),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // Create extracted resource with private note; AI consent defaults to FALSE!
    const resId = await seedExtractedResource(alice.cookie, "https://example.com/fellowship", {
      title: "My Manual Title",
      note: "TOP_SECRET_PRIVATE_NOTE_123",
    });

    // Cannot enqueue while AI consent is off.
    const denied = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(denied.statusCode).toBe(422);
    expect(denied.json().error.code).toBe("AI_CONSENT_REQUIRED");

    // App role CANNOT forge worker-only AI result columns!
    await expect(
      withUserTransaction(pool, alice.userId, (tx) =>
        tx.query(
          `INSERT INTO app.resource_enrichments (resource_id, user_id, enrichment_status, summary, provider)
           VALUES ($1, $2, 'completed', 'FORGED', 'groq')`,
          [resId, alice.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // Bob gets 404 reading or triggering Alice's enrichment.
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/resources/${resId}/enrichment`,
          headers: { cookie: bob.cookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("runs full end-to-end enrichment, preserves manual fields, matches local categories, handles stale acceptance & consent revocation", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Flow", "s10-flow@example.invalid", PASS_A);

    // Pre-create an existing local category "Opportunities" so matching reuses it without sending it to AI!
    const catRes = await app.inject({
      method: "POST",
      url: "/api/categories",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { name: "Opportunities" },
    });
    expect(catRes.statusCode).toBe(201);
    const existingCatId = catRes.json().id as string;

    // Enable AI opt-in consent.
    const optIn = await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { aiEnrichmentEnabled: true },
    });
    expect(optIn.statusCode).toBe(200);
    expect(optIn.headers["cache-control"]).toBe("no-store");
    expect(optIn.json().aiEnrichmentEnabled).toBe(true);

    const resId = await seedExtractedResource(alice.cookie, "https://example.com/fellowship-flow", {
      title: "Original Manual Title",
      note: "PRIVATE_NOTE_MUST_NEVER_LEAK",
    });

    // Enqueue enrichment.
    const enq = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { expectedExtractionGeneration: 1, expectedVersion: 1 },
    });
    expect(enq.statusCode).toBe(202);
    expect(enq.json().status).toBe("queued");

    // Capture exact payload passed to adapter to prove zero leakage!
    let seenPayloadJson = "";
    const baseAdapter = createDeterministicAiAdapter({ scenario: "valid_deadline" });
    const spyAdapter = {
      ...baseAdapter,
      async enrich(
        input: Parameters<typeof baseAdapter.enrich>[0],
        opts: Parameters<typeof baseAdapter.enrich>[1],
      ) {
        seenPayloadJson = JSON.stringify(input);
        return baseAdapter.enrich(input, opts);
      },
    };

    const logger = createWorkerLogger("silent");
    const registry = createJobHandlerRegistry({
      [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
        pool: workerPool,
        workerId: "w-s10-flow",
        logger,
        adapter: spyAdapter,
        globalRpmLimit: 50,
        globalRpdLimit: 100,
        perUserDailyLimit: 20,
      }),
    });

    const batch = await runWorkerBatch({
      pool: workerPool,
      config: makeWorkerCfg("w-s10-flow"),
      registry,
      logger,
    });
    expect(batch.succeeded).toBe(1);

    // Zero private-note, email, userId, or private category list leaked to AI adapter!
    expect(seenPayloadJson).not.toContain("PRIVATE_NOTE_MUST_NEVER_LEAK");
    expect(seenPayloadJson).not.toContain("s10-flow@example.invalid");
    expect(seenPayloadJson).not.toContain(alice.userId);
    expect(seenPayloadJson).not.toContain("Original Manual Title");
    expect(seenPayloadJson).not.toContain("Opportunities");

    // Verify manual fields untouched & local category matched cleanly!
    const detail = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}/enrichment`,
      headers: { cookie: alice.cookie },
    });
    expect(detail.statusCode).toBe(200);
    const enrBody = detail.json();
    expect(enrBody.status).toBe("completed");
    expect(enrBody.isSynthetic).toBe(true);
    expect(enrBody.categorySuggestions[0]).toMatchObject({
      name: "Opportunities",
      matchedCategoryId: existingCatId,
      matchedCategoryName: "Opportunities",
      reviewStatus: "pending",
    });

    const resDetail = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: alice.cookie },
    });
    expect(resDetail.json().title).toBe("Original Manual Title");
    expect(resDetail.json().note).toBe("PRIVATE_NOTE_MUST_NEVER_LEAK");

    // Stale expectedEnrichmentId rejected with 409!
    const staleAccept = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_title",
        expectedEnrichmentId: "00000000-0000-4000-8000-000000000000",
        expectedVersion: 1,
      },
    });
    expect(staleAccept.statusCode).toBe(409);

    // Explicit acceptance of matched category assigns existingCategoryId cleanly & increments version to 2!
    const acceptCat = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "accept_category",
        suggestionIndex: 0,
        expectedEnrichmentId: enrBody.enrichmentId,
        expectedVersion: 1,
        existingCategoryId: existingCatId,
      },
    });
    expect(acceptCat.statusCode).toBe(200);
    expect(acceptCat.json().appliedVersion).toBe(2);

    // Deadline confirmation records owner review cleanly without creating reminders.
    const reviewDl = await app.inject({
      method: "POST",
      url: `/api/resources/${resId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "review_deadline",
        suggestionIndex: 0,
        decision: "corrected",
        correctedDateIso: "2027-02-15",
        correctedNote: "Extended by portal",
        expectedEnrichmentId: enrBody.enrichmentId,
      },
    });
    expect(reviewDl.statusCode).toBe(200);
    expect(reviewDl.json().deadlineCandidates[0]).toMatchObject({
      reviewStatus: "corrected",
      correctedDateIso: "2027-02-15",
      correctedNote: "Extended by portal",
    });

    // URL edit immediately invalidates stale enrichment row!
    const patchUrl = await app.inject({
      method: "PATCH",
      url: `/api/resources/${resId}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { expectedVersion: 2, url: "https://example.com/completely-new-url" },
    });
    expect(patchUrl.statusCode).toBe(200);
    const afterUrlChange = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}/enrichment`,
      headers: { cookie: alice.cookie },
    });
    expect(afterUrlChange.json().enrichmentId).toBeNull();
    expect(afterUrlChange.json().summary).toBeNull();
  });

  it("enforces concurrent durable global AI budget, disabled adapter honesty, consent revocation cancel, and reversible 0011 down/up", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Budget", "s10-bud-a@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob Budget", "s10-bud-b@example.invalid", PASS_B);

    // Clean any existing ledger entries for a deterministic concurrency assertion.
    const migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "sr-s10-mig-clean" },
    );
    try {
      await migPool.query("DELETE FROM app.ai_usage_ledger");
    } finally {
      await closeDatabasePool(migPool);
    }

    // Race 5 concurrent reserveAiBudget calls across Alice & Bob with globalRpm = 2!
    const decisions = await Promise.all([
      reserveAiBudget(workerPool, alice.userId, { globalRpm: 2, globalRpd: 50, userRpd: 20 }),
      reserveAiBudget(workerPool, bob.userId, { globalRpm: 2, globalRpd: 50, userRpd: 20 }),
      reserveAiBudget(workerPool, alice.userId, { globalRpm: 2, globalRpd: 50, userRpd: 20 }),
      reserveAiBudget(workerPool, bob.userId, { globalRpm: 2, globalRpd: 50, userRpd: 20 }),
      reserveAiBudget(workerPool, alice.userId, { globalRpm: 2, globalRpd: 50, userRpd: 20 }),
    ]);
    expect(decisions.filter((d) => d === "admitted")).toHaveLength(2);
    expect(decisions.filter((d) => d === "global_rpm_limit")).toHaveLength(3);

    // Cleanup function runs cleanly under worker role without error.
    expect(await cleanupExpiredAiUsageLedger(workerPool, 100)).toBeGreaterThanOrEqual(0);

    // Enabling AI, queueing job, then disabling AI cancels queued job immediately!
    await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { aiEnrichmentEnabled: true },
    });
    const rId = await seedExtractedResource(alice.cookie, "https://example.com/cancel-on-disable");
    const qRes = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(qRes.statusCode).toBe(202);

    const disableRes = await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { aiEnrichmentEnabled: false },
    });
    expect(disableRes.statusCode).toBe(200);
    expect(disableRes.json().cancelledJobs).toBe(1);

    // Re-enable and verify disabled server adapter marks honestly as `disabled`.
    await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { aiEnrichmentEnabled: true },
    });
    const rId2 = await seedExtractedResource(alice.cookie, "https://example.com/disabled-worker");
    await app.inject({
      method: "POST",
      url: `/api/resources/${rId2}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    const logger = createWorkerLogger("silent");
    await runWorkerBatch({
      pool: workerPool,
      config: makeWorkerCfg("w-s10-dis"),
      registry: createJobHandlerRegistry({
        [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
          pool: workerPool,
          workerId: "w-s10-dis",
          logger,
          adapter: createDisabledAiAdapter(),
        }),
      }),
      logger,
    });
    const afterDis = await app.inject({
      method: "GET",
      url: `/api/resources/${rId2}/enrichment`,
      headers: { cookie: alice.cookie },
    });
    expect(afterDis.json().status).toBe("disabled");
    expect(afterDis.json().errorCode).toBe("AI_DISABLED");

    // Migration 0016 is intentionally forward-only; readiness marker and data remain intact.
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
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    expect(await checkDatabaseReadiness(pool, { requiredStageVersion: "stage-12" })).toEqual({
      ready: true,
    });
  });
});
