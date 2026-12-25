import {
  assertSameTestDatabaseTarget,
  beginEnrichmentAttempt,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistEnrichmentSuccess,
  persistExtractionResult,
  reconcilePendingAutoEnrichments,
  reserveAiBudget,
  runMigrationsUp,
  scheduleAutoEnrichment,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import {
  ENRICHMENT_JOB_TYPE,
  EXTRACTION_JOB_TYPE,
  MAX_TAGS_PER_RESOURCE,
} from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { createDeterministicAiAdapter } from "../../worker/src/ai/adapters/test-deterministic.js";
import { createEnrichmentHandler } from "../../worker/src/ai/handler.js";
import { loadWorkerConfig } from "../../worker/src/config.js";
import { runWorkerBatch } from "../../worker/src/engine.js";
import { createExtractionHandler } from "../../worker/src/extraction/handler.js";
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
const PASS = "Stage10R_Strong_Pass_#2026";

describe("Stage 10-R — Remediation regressions (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let migPool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const prevAiEnv = process.env.AI_ENRICHMENT_ENABLED;
  const prevCatQuota = process.env.CATEGORY_QUOTA_PER_USER;
  const prevTagQuota = process.env.TAG_QUOTA_PER_USER;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await migPool.query("DELETE FROM app.users WHERE email LIKE 's10r-%@example.invalid'");
    await migPool.query(
      "DELETE FROM app.ai_usage_ledger WHERE window_kind IN ('global_minute','global_day','user_day','global_tokens_minute','global_tokens_day')",
    );
  };

  const makeWorkerCfg = (workerId: string) =>
    loadWorkerConfig({
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      WORKER_MODE: "batch",
      WORKER_ID: workerId,
      WORKER_CONCURRENCY: "1",
      WORKER_BATCH_SIZE: "5",
      WORKER_LEASE_DURATION_MS: "10000",
      WORKER_HEARTBEAT_INTERVAL_MS: "3000",
      WORKER_HANDLER_TIMEOUT_MS: "15000",
      WORKER_BATCH_BUDGET_MS: "25000",
      WORKER_SHUTDOWN_GRACE_MS: "3000",
    });

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) {
      return raw.map((c) => String(c).split(";")[0]).join("; ");
    }
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  async function registerVerifySignIn(name: string, email: string) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password: PASS, callbackURL: "/verify-email?verified=true" },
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
      payload: { email, password: PASS },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = getSetCookie(signIn);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    return { cookie, userId: me.json<{ user: { id: string } }>().user.id };
  }

  async function enableAi(cookie: string, enabled: boolean) {
    const res = await app.inject({
      method: "PATCH",
      url: "/api/ai/preferences",
      headers: { origin: ORIGIN, cookie },
      payload: { aiEnrichmentEnabled: enabled },
    });
    expect(res.statusCode).toBe(200);
  }

  async function completeExtractionViaWorker(
    resourceId: string,
    readableText: string,
    opts: { serverAiAvailable?: boolean } = {},
  ) {
    const jobs = await claimJobs(workerPool, {
      workerId: "w-s10r-ext",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job = jobs.find((j) => j.resourceId === resourceId)!;
    const gen = Number((job.payload as { generation: number }).generation);
    const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "w-s10r-ext" };
    const started = await beginExtractionAttempt(workerPool, fence, resourceId, gen);
    expect(started.status).toBe("ready");
    const persisted = await persistExtractionResult(workerPool, fence, resourceId, gen, {
      status: "extracted",
      errorCode: null,
      sourceHost: "example.com",
      httpStatus: 200,
      contentLengthBytes: 512,
      title: "Extracted Title",
      description: "Extracted Desc",
      siteName: "Example",
      language: "en",
      readableText,
      wordCount: readableText.split(/\s+/).length,
    });
    expect(persisted).toBe(true);
    let autoOutcome: string | undefined;
    if (opts.serverAiAvailable !== undefined) {
      autoOutcome = await scheduleAutoEnrichment(workerPool, {
        resourceId,
        extractionGeneration: gen,
        serverAiAvailable: opts.serverAiAvailable,
      });
    }
    await completeJobSucceeded(workerPool, fence);
    return { gen, autoOutcome };
  }

  beforeAll(async () => {
    process.env.AI_ENRICHMENT_ENABLED = "true";
    process.env.CATEGORY_QUOTA_PER_USER = "2";
    process.env.TAG_QUOTA_PER_USER = "25";

    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-s10r-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-s10r-mig" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "saved-resources-s10r-mig-cleanup" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, {
      applicationName: "saved-resources-s10r-worker",
    });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });
    await clearData();

    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
        LOG_LEVEL: "silent",
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: "stage10r_integration_ephemeral_secret_entropy_1234",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        AUTH_RATE_LIMIT_ENABLED: "false",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
        RESOURCE_RATE_LIMIT_READ_MAX: "200",
        CATEGORY_QUOTA_PER_USER: "2",
        TAG_QUOTA_PER_USER: "25",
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
  });

  afterAll(async () => {
    if (prevAiEnv === undefined) delete process.env.AI_ENRICHMENT_ENABLED;
    else process.env.AI_ENRICHMENT_ENABLED = prevAiEnv;
    if (prevCatQuota === undefined) delete process.env.CATEGORY_QUOTA_PER_USER;
    else process.env.CATEGORY_QUOTA_PER_USER = prevCatQuota;
    if (prevTagQuota === undefined) delete process.env.TAG_QUOTA_PER_USER;
    else process.env.TAG_QUOTA_PER_USER = prevTagQuota;

    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
        if (migPool) await closeDatabasePool(migPool);
      },
      destructiveCleanup: clearData,
    });
  });

  it("FIX-S10R-01: automatically schedules enrichment after eligible extraction, skips backfill, and recovers crashes", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Auto", "s10r-auto@example.invalid");

    // 1. Pre-existing extracted link saved BEFORE enabling AI must NOT be backfilled!
    const oldRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/pre-existing" },
    });
    const oldId = oldRes.json<{ id: string }>().id;
    const oldExt = await completeExtractionViaWorker(
      oldId,
      "Historical article saved before user ever opted into AI enrichment.",
      { serverAiAvailable: true },
    );
    expect(oldExt.autoOutcome).toBe("consent_required");

    await enableAi(alice.cookie, true);
    expect(
      (await reconcilePendingAutoEnrichments(workerPool, { serverAiAvailable: true })).scheduled,
    ).toBe(0);

    // 2. Newly saved link processed through real worker extraction handler automatically queues EXACTLY 1 enrichment job!
    const newRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/auto-enrich" },
    });
    const newId = newRes.json<{ id: string }>().id;
    const logger = createWorkerLogger("silent");
    let observedOutcome: string | undefined;
    let observedErr: unknown;
    const batchRes = await runWorkerBatch({
      pool: workerPool,
      config: { ...makeWorkerCfg("w-s10r-auto-ext"), WORKER_BATCH_SIZE: 1 },
      registry: createJobHandlerRegistry({
        [EXTRACTION_JOB_TYPE]: createExtractionHandler({
          pool: workerPool,
          workerId: "w-s10r-auto-ext",
          logger,
          fetchFn: async (url) => ({
            ok: true,
            finalUrl: url,
            finalHost: "example.com",
            httpStatus: 200,
            bodyBytes: 256,
            html: "<html><title>Auto</title><body><p>Sufficient readable webpage text for automatic enrichment scheduling.</p></body></html>",
            durationMs: 10,
            redirectCount: 0,
          }),
          parseFn: async () => ({
            ok: true,
            durationMs: 5,
            result: {
              status: "extracted",
              reasonCode: null,
              title: "Auto Page",
              description: "Auto description.",
              siteName: "Example",
              language: "en",
              readableText: "Sufficient readable webpage text for automatic enrichment scheduling.",
              wordCount: 9,
            },
          }),
          onExtractionPersisted: async (info) => {
            try {
              observedOutcome = await scheduleAutoEnrichment(workerPool, {
                resourceId: info.resourceId,
                extractionGeneration: info.generation,
                serverAiAvailable: true,
              });
            } catch (e) {
              observedErr = e;
            }
          },
        }),
      }),
      logger,
    });
    expect(observedErr).toBeUndefined();
    expect(batchRes.succeeded).toBe(1);
    expect(observedOutcome).toBe("queued");

    const autoJobs = await migPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.background_jobs WHERE resource_id = $1 AND job_type = $2 AND status = 'queued'`,
      [newId, ENRICHMENT_JOB_TYPE],
    );
    expect(autoJobs.rows[0]?.cnt).toBe(1);

    // 3. Crash recovery: extraction persisted with auto_enrichment_pending = true but hook never ran!
    const crashRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/crash-recover" },
    });
    const crashId = crashRes.json<{ id: string }>().id;
    await completeExtractionViaWorker(
      crashId,
      "Article whose extraction worker crashed before calling scheduleAutoEnrichment.",
      // Omitting serverAiAvailable intentionally simulates crash before scheduling hook!
    );
    const recovered = await reconcilePendingAutoEnrichments(workerPool, {
      serverAiAvailable: true,
    });
    expect(recovered.scheduled).toBe(1);
    const crashJobs = await migPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.background_jobs WHERE resource_id = $1 AND job_type = $2 AND status = 'queued'`,
      [crashId, ENRICHMENT_JOB_TYPE],
    );
    expect(crashJobs.rows[0]?.cnt).toBe(1);
  });

  it("FIX-S10R-02: handles URL change re-enrichment without idempotency conflict, blocks stale accept/persist, and deduplicates crash-after-persist", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Gen", "s10r-gen@example.invalid");
    await enableAi(alice.cookie, true);

    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/url-a" },
    });
    const rId = created.json<{ id: string }>().id;
    let version = created.json<{ version: number }>().version;
    await completeExtractionViaWorker(
      rId,
      "Original URL A extracted readable webpage content with enough length.",
      { serverAiAvailable: false },
    );

    // Concurrent manual enqueue deduplicates cleanly to 1 queued job.
    const [q1, q2] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/resources/${rId}/enrichment`,
        headers: { origin: ORIGIN, cookie: alice.cookie },
        payload: {},
      }),
      app.inject({
        method: "POST",
        url: `/api/resources/${rId}/enrichment`,
        headers: { origin: ORIGIN, cookie: alice.cookie },
        payload: {},
      }),
    ]);
    expect(q1.statusCode).toBe(202);
    expect(q2.statusCode).toBe(202);
    expect(q1.json().enrichmentId).toBe(q2.json().enrichmentId);

    const enrIdA = q1.json<{ enrichmentId: string }>().enrichmentId;
    const logger = createWorkerLogger("silent");
    const adapterSpy = vi.fn(createDeterministicAiAdapter({ scenario: "valid_article" }).enrich);
    await runWorkerBatch({
      pool: workerPool,
      config: makeWorkerCfg("w-s10r-gen-1"),
      registry: createJobHandlerRegistry({
        [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
          pool: workerPool,
          workerId: "w-s10r-gen-1",
          logger,
          adapter: {
            provider: "test-deterministic",
            model: "deterministic-fixture-v1",
            isEnabled: true,
            isSynthetic: true,
            enrich: adapterSpy,
          },
        }),
      }),
      logger,
    });
    expect(adapterSpy).toHaveBeenCalledTimes(1);

    // Change URL from A -> B while URL A's historical job REMAINS in app.background_jobs!
    const editRes = await app.inject({
      method: "PATCH",
      url: `/api/resources/${rId}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { expectedVersion: version, url: "https://example.com/url-b" },
    });
    expect(editRes.statusCode).toBe(200);
    version = editRes.json<{ version: number }>().version;
    await completeExtractionViaWorker(
      rId,
      "Updated URL B extracted readable webpage content with enough length.",
      { serverAiAvailable: false },
    );

    // Enrich URL B — MUST succeed (202) with zero idempotency conflict!
    const qB = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(qB.statusCode).toBe(202);
    expect(qB.json().enrichmentId).not.toBe(enrIdA);

    // Direct API acceptance of URL A's old enrichmentId is rejected with 409!
    const staleAccept = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_title",
        expectedEnrichmentId: enrIdA,
        expectedVersion: version,
      },
    });
    expect(staleAccept.statusCode).toBe(409);

    // Claim URL B job, persist enrichment durably, simulate crash BEFORE ack -> next begin returns already_completed!
    const jobsB = await claimJobs(workerPool, {
      workerId: "w-s10r-gen-2",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const jobB = jobsB.find((j) => j.resourceId === rId)!;
    const pB = jobB.payload as {
      generation: number;
      sourceExtractionGeneration: number;
      enrichmentId: string;
    };
    const fenceB = { jobId: jobB.id, leaseToken: jobB.leaseToken, workerId: "w-s10r-gen-2" };
    const b1 = await beginEnrichmentAttempt(
      workerPool,
      fenceB,
      rId,
      pB.generation,
      pB.sourceExtractionGeneration,
      { expectedEnrichmentId: pB.enrichmentId },
    );
    expect(b1.status).toBe("ready");
    const persistedB = await persistEnrichmentSuccess(
      workerPool,
      fenceB,
      rId,
      pB.generation,
      pB.sourceExtractionGeneration,
      {
        provider: "test-deterministic",
        model: "deterministic-fixture-v1",
        isSynthetic: true,
        expectedEnrichmentId: pB.enrichmentId,
        output: {
          suggestedTitle: "URL B Title",
          summary: "URL B Summary",
          purpose: "article",
          purposeDetail: null,
          categorySuggestions: [],
          tagSuggestions: [],
          nextActions: [],
          deadlineCandidates: [],
          uncertaintyNotes: [],
        },
      },
    );
    expect(persistedB).toBe(true);
    const replayAttempt = await beginEnrichmentAttempt(
      workerPool,
      fenceB,
      rId,
      pB.generation,
      pB.sourceExtractionGeneration,
      { expectedEnrichmentId: pB.enrichmentId },
    );
    expect(replayAttempt.status).toBe("already_completed");
    await completeJobSucceeded(workerPool, fenceB);

    // Same-URL manual re-extraction invalidates direct acceptance of URL B's enrichment!
    await migPool.query(
      `UPDATE app.resource_extractions SET generation = generation + 1 WHERE resource_id = $1`,
      [rId],
    );
    const staleAfterReextract = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_title",
        expectedEnrichmentId: pB.enrichmentId,
        expectedVersion: version,
      },
    });
    expect(staleAfterReextract.statusCode).toBe(409);
  });

  it("FIX-S10R-03: aborts with zero provider calls when consent revoked or resource changed after budget reservation", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Barrier", "s10r-barrier@example.invalid");
    await enableAi(alice.cookie, true);

    const r1 = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/revoke-mid" },
    });
    const rId1 = r1.json<{ id: string }>().id;
    await completeExtractionViaWorker(
      rId1,
      "Readable content for deterministic pre-dispatch consent revocation test.",
      { serverAiAvailable: false },
    );
    await app.inject({
      method: "POST",
      url: `/api/resources/${rId1}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });

    const providerSpy = vi.fn(createDeterministicAiAdapter({ scenario: "valid_article" }).enrich);
    const logger = createWorkerLogger("silent");
    await runWorkerBatch({
      pool: workerPool,
      config: makeWorkerCfg("w-s10r-barrier"),
      registry: createJobHandlerRegistry({
        [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
          pool: workerPool,
          workerId: "w-s10r-barrier",
          logger,
          adapter: {
            provider: "test-deterministic",
            model: "deterministic-fixture-v1",
            isEnabled: true,
            isSynthetic: true,
            enrich: providerSpy,
          },
          afterBudgetReserveHook: async () => {
            // Revoke consent deterministically AFTER budget reservation succeeded!
            await enableAi(alice.cookie, false);
          },
        }),
      }),
      logger,
    });
    // MUST make ZERO provider calls!
    expect(providerSpy).toHaveBeenCalledTimes(0);

    // Budget reservation is conservatively retained in app.ai_usage_ledger (not refunded).
    const ledger = await migPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM app.ai_usage_ledger WHERE window_kind = 'global_tokens_day' AND reserved_count > 0`,
    );
    expect(ledger.rows[0]?.cnt).toBe(1);

    // Resource URL edit / extraction generation bump during same barrier also yields ZERO calls.
    await enableAi(alice.cookie, true);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/edit-mid" },
    });
    const rId2 = r2.json<{ id: string }>().id;
    await completeExtractionViaWorker(
      rId2,
      "Readable content for deterministic pre-dispatch generation change test.",
      { serverAiAvailable: false },
    );
    await app.inject({
      method: "POST",
      url: `/api/resources/${rId2}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    await runWorkerBatch({
      pool: workerPool,
      config: makeWorkerCfg("w-s10r-barrier-2"),
      registry: createJobHandlerRegistry({
        [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
          pool: workerPool,
          workerId: "w-s10r-barrier-2",
          logger,
          adapter: {
            provider: "test-deterministic",
            model: "deterministic-fixture-v1",
            isEnabled: true,
            isSynthetic: true,
            enrich: providerSpy,
          },
          afterBudgetReserveHook: async () => {
            await migPool.query(
              `UPDATE app.resource_extractions SET generation = generation + 1 WHERE resource_id = $1`,
              [rId2],
            );
          },
        }),
      }),
      logger,
    });
    expect(providerSpy).toHaveBeenCalledTimes(0);
  });

  it("FIX-S10R-05: enforces durable concurrent token & request budgets atomically across multiple workers", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Tok", "s10r-tok-a@example.invalid");
    const bob = await registerVerifySignIn("Bob Tok", "s10r-tok-b@example.invalid");

    // 5 concurrent callers requesting 2,000 tokens each with TPM=5,000 -> EXACTLY 2 admitted!
    const tpmDecisions = await Promise.all([
      reserveAiBudget(workerPool, alice.userId, {
        globalRpm: 10,
        globalRpd: 50,
        userRpd: 20,
        globalTpm: 5_000,
        globalTpd: 50_000,
        estimatedTokens: 2_000,
      }),
      reserveAiBudget(workerPool, bob.userId, {
        globalRpm: 10,
        globalRpd: 50,
        userRpd: 20,
        globalTpm: 5_000,
        globalTpd: 50_000,
        estimatedTokens: 2_000,
      }),
      reserveAiBudget(workerPool, alice.userId, {
        globalRpm: 10,
        globalRpd: 50,
        userRpd: 20,
        globalTpm: 5_000,
        globalTpd: 50_000,
        estimatedTokens: 2_000,
      }),
      reserveAiBudget(workerPool, bob.userId, {
        globalRpm: 10,
        globalRpd: 50,
        userRpd: 20,
        globalTpm: 5_000,
        globalTpd: 50_000,
        estimatedTokens: 2_000,
      }),
      reserveAiBudget(workerPool, alice.userId, {
        globalRpm: 10,
        globalRpd: 50,
        userRpd: 20,
        globalTpm: 5_000,
        globalTpd: 50_000,
        estimatedTokens: 2_000,
      }),
    ]);
    expect(tpmDecisions.filter((d) => d === "admitted")).toHaveLength(2);
    expect(tpmDecisions.filter((d) => d === "global_tpm_limit")).toHaveLength(3);

    // Next request exceeding TPD returns global_tpd_limit cleanly.
    const tpdDenied = await reserveAiBudget(workerPool, alice.userId, {
      globalRpm: 10,
      globalRpd: 50,
      userRpd: 20,
      globalTpm: 10_000,
      globalTpd: 5_000,
      estimatedTokens: 2_000,
    });
    expect(tpdDenied).toBe("global_tpd_limit");

    // Verify ledger stores ONLY hashed user bucket keys and exact token totals (4,000).
    const rows = await migPool.query<{
      window_kind: string;
      reserved_count: number;
      window_key: string;
    }>(`SELECT window_kind, reserved_count, window_key FROM app.ai_usage_ledger`);
    const tokMin = rows.rows.find((r) => r.window_kind === "global_tokens_minute");
    expect(tokMin?.reserved_count).toBe(4_000);
    for (const r of rows.rows) {
      expect(r.window_key).not.toContain(alice.userId);
      expect(r.window_key).not.toContain(bob.userId);
    }
  });

  it("FIX-S10R-06: reuses org quotas & NFC validation, prevents orphan tag creation at limit, validates reject indices, and enforces deadline correction rules", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Org", "s10r-org@example.invalid");
    await enableAi(alice.cookie, true);

    // Create 2 categories (configured CATEGORY_QUOTA_PER_USER=2).
    await app.inject({
      method: "POST",
      url: "/api/categories",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { name: "Cat One" },
    });
    await app.inject({
      method: "POST",
      url: "/api/categories",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { name: "Cat Two" },
    });

    // Create resource and fill it to MAX_TAGS_PER_RESOURCE (20 tags).
    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/org-atomic" },
    });
    const rId = created.json<{ id: string }>().id;
    let version = created.json<{ version: number }>().version;
    const tagIds: string[] = [];
    for (let i = 1; i <= MAX_TAGS_PER_RESOURCE; i++) {
      const tr = await app.inject({
        method: "POST",
        url: "/api/tags",
        headers: { origin: ORIGIN, cookie: alice.cookie },
        payload: { name: `tag-${i}` },
      });
      tagIds.push(tr.json<{ id: string }>().id);
    }
    const fill = await app.inject({
      method: "PATCH",
      url: `/api/resources/${rId}`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { expectedVersion: version, tagIds },
    });
    expect(fill.statusCode).toBe(200);
    version = fill.json<{ version: number }>().version;

    await completeExtractionViaWorker(
      rId,
      "Extracted text for atomic tag/category quota and deadline correction tests.",
      { serverAiAvailable: false },
    );
    const qRes = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    const enrId = qRes.json<{ enrichmentId: string }>().enrichmentId;

    const jobs = await claimJobs(workerPool, {
      workerId: "w-s10r-org",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const job = jobs.find((j) => j.resourceId === rId)!;
    const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "w-s10r-org" };
    await beginEnrichmentAttempt(workerPool, fence, rId, 1, 1, { expectedEnrichmentId: enrId });
    await persistEnrichmentSuccess(workerPool, fence, rId, 1, 1, {
      provider: "test-deterministic",
      model: "deterministic-fixture-v1",
      isSynthetic: true,
      expectedEnrichmentId: enrId,
      output: {
        suggestedTitle: "Org Title",
        summary: "Org Summary",
        purpose: "article",
        purposeDetail: null,
        categorySuggestions: ["Cat Three", "\u200B\u200C"],
        tagSuggestions: ["brand-new-orphan-check"],
        nextActions: [],
        deadlineCandidates: [
          {
            label: "Due",
            dateIso: "2027-02-01",
            rawText: "Feb 1, 2027",
            precision: "exact_date",
            timeText: null,
            timezoneMentioned: null,
            evidence: "Due Feb 1, 2027.",
            isExpired: false,
          },
        ],
        uncertaintyNotes: [],
      },
    });
    await completeJobSucceeded(workerPool, fence);

    // 1. Category creation blocked by configured CATEGORY_QUOTA_PER_USER=2 (not hardcoded 100!).
    const catLimit = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "accept_category",
        suggestionIndex: 0,
        expectedEnrichmentId: enrId,
        expectedVersion: version,
        createIfMissing: true,
      },
    });
    expect(catLimit.statusCode).toBe(429);

    // 2. Invisible zero-width-only category name rejected via canonical dictionaryName()!
    const invisible = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "accept_category",
        suggestionIndex: 1,
        expectedEnrichmentId: enrId,
        expectedVersion: version,
        createIfMissing: true,
      },
    });
    expect(invisible.statusCode).toBe(422);

    // 3. Accepting new tag when resource already has 20 tags returns 429 AND leaves ZERO orphan tag row!
    const tagLimit = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "accept_tag",
        suggestionIndex: 0,
        expectedEnrichmentId: enrId,
        expectedVersion: version,
        createIfMissing: true,
      },
    });
    expect(tagLimit.statusCode).toBe(429);
    const orphanCheck = await withUserTransaction(pool, alice.userId, (tx) =>
      tx.query(`SELECT count(*)::int AS cnt FROM app.tags WHERE user_id = $1 AND name = $2`, [
        alice.userId,
        "brand-new-orphan-check",
      ]),
    );
    expect(orphanCheck.rows[0]?.cnt).toBe(0);

    // 4. Out-of-bounds reject_suggestion index returns 422!
    const badReject = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "reject_suggestion",
        target: "category",
        suggestionIndex: 2,
        expectedEnrichmentId: enrId,
      },
    });
    expect(badReject.statusCode).toBe(422);

    // 5. Deadline correction without date or clearDate returns 400; with clearDate: true succeeds (200)!
    const badDl = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "review_deadline",
        suggestionIndex: 0,
        decision: "corrected",
        correctedDateIso: null,
        expectedEnrichmentId: enrId,
      },
    });
    expect(badDl.statusCode).toBe(400);

    const clearDl = await app.inject({
      method: "POST",
      url: `/api/resources/${rId}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "review_deadline",
        suggestionIndex: 0,
        decision: "corrected",
        correctedDateIso: null,
        clearDate: true,
        correctedNote: "No firm deadline after checking.",
        expectedEnrichmentId: enrId,
      },
    });
    expect(clearDl.statusCode).toBe(200);
    expect(clearDl.json().deadlineCandidates[0].correctedDateIso).toBeNull();
    expect(clearDl.json().deadlineCandidates[0].reviewStatus).toBe("corrected");
  });
});
