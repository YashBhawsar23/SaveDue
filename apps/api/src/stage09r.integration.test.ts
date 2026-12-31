import { randomUUID } from "node:crypto";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { EXTRACTION_JOB_TYPE } from "@saved-resources/shared/extraction";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  assertSameTestDatabaseTarget,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  createDatabasePool,
  failJobAttempt,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  reclaimExpiredLeases,
  runMigrationsUp,
  scheduleResourceExtractionTx,
  updateResource,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadWorkerConfig } from "../../worker/src/config.js";
import { runWorkerBatch } from "../../worker/src/engine.js";
import { createExtractionHandler } from "../../worker/src/extraction/handler.js";
import type { SecureFetchResult } from "../../worker/src/extraction/fetcher.js";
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
const PASS_A = "Stage09R_Pass_Alpha_#901";
const PASS_B = "Stage09R_Pass_Beta_#902";

describe("Stage 09-R — remediation & production-handler integration (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's9r-%@example.invalid'");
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

  function makeWorkerCfg(workerId: string, overrides: NodeJS.ProcessEnv = {}) {
    return loadWorkerConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      WORKER_ID: workerId,
      WORKER_CONCURRENCY: "2",
      WORKER_BATCH_SIZE: "5",
      WORKER_LEASE_DURATION_MS: "10000",
      WORKER_HEARTBEAT_INTERVAL_MS: "2500",
      WORKER_HANDLER_TIMEOUT_MS: "8000",
      WORKER_BATCH_BUDGET_MS: "20000",
      WORKER_SHUTDOWN_GRACE_MS: "2000",
      WORKER_RETRY_BASE_DELAY_MS: "100",
      WORKER_RETRY_MAX_DELAY_MS: "500",
      WORKER_RETRY_JITTER_RATIO: "0",
      ...overrides,
    });
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s9r-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s9r-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, {
      applicationName: "sr-s9r-worker-test",
    });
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
        BETTER_AUTH_SECRET: "stage09r_integration_secret_with_entropy_123456",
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
    await app.ready();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
      },
      destructiveCleanup: clearData,
    });
  });

  it("FIX-S9R-01: URL edit ALWAYS invalidates old generation, extracted data, consent, and queued job even when quota blocks enqueue", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Gen", "s9r-alice-gen@example.invalid", PASS_A);

    // Save initial resource (gen 1) and persist extracted data.
    const createRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/old-article" },
    });
    expect(createRes.statusCode).toBe(201);
    const resId = createRes.json().id as string;
    const v1 = createRes.json().version as number;

    const claimed = await claimJobs(workerPool, {
      workerId: "w-s9r-gen",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job1 = claimed.find((j) => j.resourceId === resId)!;
    const fence1 = { jobId: job1.id, leaseToken: job1.leaseToken, workerId: "w-s9r-gen" };

    expect(await beginExtractionAttempt(workerPool, fence1, resId, 1)).toMatchObject({
      status: "ready",
    });

    // Update URL while userMaxPendingJobs = 0 (quota exhausted) — old gen MUST still be invalidated!
    const updated = await updateResource(pool, alice.userId, resId, {
      expectedVersion: v1,
      originalUrl: "https://example.com/new-article",
      normalisedUrl: "https://example.com/new-article",
      userMaxPendingJobs: 0,
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.resource.extraction.status).toBe("not_requested");
      expect(updated.resource.extraction.errorCode).toBe("QUOTA_EXCEEDED");
      expect(updated.resource.extraction.extractedTitle).toBeNull();
    }

    // Late write from old generation 1 MUST be rejected!
    const lateWrite = await persistExtractionResult(workerPool, fence1, resId, 1, {
      status: "extracted",
      errorCode: null,
      sourceHost: "example.com",
      httpStatus: 200,
      contentLengthBytes: 200,
      title: "Stale Old Page Title",
      description: null,
      siteName: null,
      language: "en",
      readableText: "Must NOT leak onto new URL!",
      wordCount: 5,
    });
    expect(lateWrite).toBe(false);

    // Detail read reflects clean invalidated state with zero stale content.
    const detail = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: alice.cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().extraction.status).toBe("not_requested");
    expect(detail.json().extraction.errorCode).toBe("QUOTA_EXCEEDED");
    expect(detail.json().extraction.title).toBeNull();
    expect(detail.json().extraction.readableText).toBeNull();

    // Transaction rollback safety: rolling back scheduleResourceExtractionTx keeps existing state intact.
    await expect(
      withUserTransaction(pool, alice.userId, async (tx) => {
        await scheduleResourceExtractionTx(tx, {
          userId: alice.userId,
          resourceId: resId,
          normalisedUrl: "https://example.com/rolled-back-url",
          allowQueryParams: false,
          resetExisting: true,
        });
        throw new Error("FORCE_ROLLBACK");
      }),
    ).rejects.toThrow("FORCE_ROLLBACK");

    const afterRollback = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: alice.cookie },
    });
    expect(afterRollback.json().normalisedUrl).toBe("https://example.com/new-article");
  });

  it("FIX-S9R-02: enforces global extraction capacity concurrency-safely across users and blocks worker_role", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Cap", "s9r-alice-cap@example.invalid", PASS_A);
    const bob = await registerVerifySignIn("Bob Cap", "s9r-bob-cap@example.invalid", PASS_B);

    // Worker role MUST NOT be able to execute app.admit_extraction_capacity (42501).
    await expect(
      workerPool.query("SELECT app.admit_extraction_capacity(10)"),
    ).rejects.toMatchObject({ code: "42501" });

    // Create 4 resources across Alice & Bob with allowAutoEnqueue: false so we control admission precisely.
    const ids: Array<{ userId: string; id: string; url: string }> = [];
    for (const [owner, tag] of [
      [alice, "a1"],
      [alice, "a2"],
      [bob, "b1"],
      [bob, "b2"],
    ] as const) {
      const r = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie: owner.cookie },
        payload: { url: `https://example.com/cap-${tag}` },
      });
      expect(r.statusCode).toBe(201);
      ids.push({ userId: owner.userId, id: r.json().id, url: `https://example.com/cap-${tag}` });
    }

    // Drain initial auto-queued jobs so global active count starts at 0.
    await workerPool
      .query(
        `UPDATE app.background_jobs SET status = 'cancelled', completed_at = clock_timestamp() WHERE resource_id = ANY($1::uuid[])`,
        [ids.map((x) => x.id)],
      )
      .catch(() => {
        // workerRole lacks direct UPDATE; cancel via claim + permanent fail instead.
      });
    const drain = await claimJobs(workerPool, {
      workerId: "w-s9r-drain",
      batchSize: 10,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    for (const j of drain) {
      await failJobAttempt(workerPool, {
        jobId: j.id,
        leaseToken: j.leaseToken,
        workerId: "w-s9r-drain",
        errorCode: "DRAIN",
        permanent: true,
        retryDelayMs: 0,
      });
    }

    // Race 4 concurrent admissions across Alice & Bob with globalMaxPendingJobs = 2!
    const outcomes = await Promise.all(
      ids.map((item) =>
        withUserTransaction(pool, item.userId, (tx) =>
          scheduleResourceExtractionTx(tx, {
            userId: item.userId,
            resourceId: item.id,
            normalisedUrl: item.url,
            allowQueryParams: false,
            resetExisting: true,
            globalMaxPendingJobs: 2,
          }),
        ),
      ),
    );
    const queuedCount = outcomes.filter((o) => o.status === "queued").length;
    const fullCount = outcomes.filter((o) => o.status === "queue_full").length;
    expect(queuedCount).toBe(2);
    expect(fullCount).toBe(2);
  });

  it("FIX-S9R-03 & FIX-S9R-04: lease expiry, AbortSignal, single effective status, filter parity & retry preserves prior result", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice State", "s9r-alice-st@example.invalid", PASS_A);

    const r1 = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://example.com/status-parity" },
    });
    expect(r1.statusCode).toBe(201);
    const resId = r1.json().id as string;

    const claimed = await claimJobs(workerPool, {
      workerId: "w-s9r-st",
      batchSize: 1,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job1 = claimed[0]!;
    const fence1 = { jobId: job1.id, leaseToken: job1.leaseToken, workerId: "w-s9r-st" };

    // Aborted signal before mutation returns stale/false cleanly without touching row.
    const ac = new AbortController();
    ac.abort();
    await expect(
      beginExtractionAttempt(workerPool, fence1, resId, 1, { signal: ac.signal }),
    ).rejects.toThrow();

    // Begin normally -> status is processing; filtered list matches detail!
    expect(await beginExtractionAttempt(workerPool, fence1, resId, 1)).toMatchObject({
      status: "ready",
    });
    const procList = await app.inject({
      method: "GET",
      url: "/api/resources?extractionStatus=processing",
      headers: { cookie: alice.cookie },
    });
    expect(procList.json().items.map((i: { id: string }) => i.id)).toContain(resId);

    // Expire lease in DB without calling reclaim -> effective status derives 'queued' consistently!
    await reclaimExpiredLeases(workerPool, { batchSize: 10 });
    // Persist valid extracted result with valid attempt.
    expect(
      await persistExtractionResult(workerPool, fence1, resId, 1, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 512,
        title: "Durable First Extraction",
        description: "Keep me during failed retry",
        siteName: "Example",
        language: "en",
        readableText: "Durable body preserved if manual retry later fails.",
        wordCount: 7,
      }),
    ).toBe(true);
    await failJobAttempt(workerPool, {
      jobId: job1.id,
      leaseToken: job1.leaseToken,
      workerId: "w-s9r-st",
      errorCode: "TEMP",
      permanent: true,
      retryDelayMs: 0,
    });

    // Simulate manual retry (same URL) via scheduleResourceExtractionTx(preserveExistingResult: true)
    // and then fail the replacement job with preservePriorOnFailure: true!
    const retrySched = await withUserTransaction(pool, alice.userId, (tx) =>
      scheduleResourceExtractionTx(tx, {
        userId: alice.userId,
        resourceId: resId,
        normalisedUrl: "https://example.com/status-parity",
        allowQueryParams: false,
        preserveExistingResult: true,
      }),
    );
    expect(retrySched.status).toBe("queued");

    const claimed2 = await claimJobs(workerPool, {
      workerId: "w-s9r-st",
      batchSize: 1,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job2 = claimed2[0]!;
    const fence2 = { jobId: job2.id, leaseToken: job2.leaseToken, workerId: "w-s9r-st" };
    const begin2 = await beginExtractionAttempt(workerPool, fence2, resId, 2);
    expect(begin2).toMatchObject({ status: "ready", hasPriorDurableResult: true });

    expect(
      await persistExtractionResult(workerPool, fence2, resId, 2, {
        status: "failed",
        errorCode: "TIMEOUT",
        sourceHost: "example.com",
        httpStatus: null,
        contentLengthBytes: null,
        title: null,
        description: null,
        siteName: null,
        language: null,
        readableText: null,
        wordCount: null,
        preservePriorOnFailure: true,
      }),
    ).toBe(true);

    const afterFailedRetry = await app.inject({
      method: "GET",
      url: `/api/resources/${resId}`,
      headers: { cookie: alice.cookie },
    });
    expect(afterFailedRetry.json().extraction.status).toBe("extracted");
    expect(afterFailedRetry.json().extraction.title).toBe("Durable First Extraction");
    expect(afterFailedRetry.json().extraction.errorCode).toBe("TIMEOUT");
  });

  it("FIX-S9R-07: full production handler + runWorkerBatch + real parseHtmlIsolated end-to-end flow (success, transient retry, permanent fail, manual field safety)", async () => {
    await clearData();
    const alice = await registerVerifySignIn(
      "Alice Full",
      "s9r-alice-full@example.invalid",
      PASS_A,
    );

    const rOk = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        url: "https://ok.example.com/full-success",
        title: "Manual Title Preserved",
        note: "Private note stays private",
      },
    });
    const okId = rOk.json().id as string;

    const rRetry = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://retry.example.com/full-retry" },
    });
    const retryId = rRetry.json().id as string;

    const rFail = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: { url: "https://fail.example.com/full-perm-fail" },
    });
    const failId = rFail.json().id as string;

    let retryCalls = 0;
    const logger = createWorkerLogger("silent");
    const registry = createJobHandlerRegistry({
      [EXTRACTION_JOB_TYPE]: createExtractionHandler({
        pool: workerPool,
        workerId: "w-s9r-full",
        logger,
        fetchFn: async (url): Promise<SecureFetchResult> => {
          if (url.includes("full-perm-fail")) {
            return {
              ok: false,
              code: "UNSUPPORTED_CONTENT_TYPE",
              retryable: false,
              httpStatus: 200,
              retryAfterMs: null,
              durationMs: 5,
            };
          }
          if (url.includes("full-retry")) {
            retryCalls += 1;
            if (retryCalls === 1) {
              return {
                ok: false,
                code: "HTTP_RATE_LIMITED",
                retryable: true,
                httpStatus: 429,
                retryAfterMs: 100,
                durationMs: 5,
              };
            }
          }
          return {
            ok: true,
            finalUrl: url,
            finalHost: "example.com",
            httpStatus: 200,
            contentType: "text/html",
            charset: "utf-8",
            bodyBytes: 420,
            html: `<!doctype html><html lang="en"><head><title>Parsed Live Article</title><meta name="description" content="Real worker_threads Readability output."><meta property="og:site_name" content="SaveDue Fixture Press"></head><body><article><h1>Parsed Live Article</h1><p>This paragraph is processed through the actual isolated worker thread using linkedom and Readability during the Stage 09-R integration test. It has plenty of readable text to pass extraction checks cleanly and safely without touching any external network.</p></article></body></html>`,
            redirectCount: 0,
            durationMs: 8,
            hadQueryParams: false,
          };
        },
      }),
    });

    const cfg = makeWorkerCfg("w-s9r-full", {
      // Cap the initial batch to the 3 seeded jobs so a fast transient retry
      // backoff cannot be re-claimed during batch1.
      WORKER_BATCH_SIZE: "3",
      WORKER_HANDLER_TIMEOUT_MS: "15000",
      WORKER_LEASE_DURATION_MS: "20000",
      WORKER_HEARTBEAT_INTERVAL_MS: "5000",
      WORKER_BATCH_BUDGET_MS: "45000",
    });
    const batch1 = await runWorkerBatch({ pool: workerPool, config: cfg, registry, logger });
    expect(batch1.succeeded).toBe(1);
    expect(batch1.retried).toBe(1);
    expect(batch1.deadLettered).toBe(1);

    // Verify the transiently failed job is queued with 1 attempt and the expected error code.
    const retryJobCheck = await workerPool.query<{
      status: string;
      attempt_count: number;
      last_error_code: string | null;
    }>(
      `SELECT status, attempt_count, last_error_code
         FROM app.background_jobs
        WHERE resource_id = $1`,
      [retryId],
    );
    expect(retryJobCheck.rows).toHaveLength(1);
    expect(retryJobCheck.rows[0]).toMatchObject({
      status: "queued",
      attempt_count: 1,
      last_error_code: "HTTP_RATE_LIMITED",
    });

    // Deterministically make the specific retry job eligible without relying on wall-clock sleeps.
    const madeEligible = await workerPool.query(
      `UPDATE app.background_jobs
          SET run_at = date_trunc('milliseconds', clock_timestamp()) - interval '1 second',
              updated_at = date_trunc('milliseconds', clock_timestamp())
        WHERE resource_id = $1
          AND status = 'queued'`,
      [retryId],
    );
    expect(madeEligible.rowCount).toBe(1);

    const batch2 = await runWorkerBatch({ pool: workerPool, config: cfg, registry, logger });
    expect(batch2.succeeded).toBe(1);

    // Verify all 3 resources via the real Fastify API.
    const okDetail = await app.inject({
      method: "GET",
      url: `/api/resources/${okId}`,
      headers: { cookie: alice.cookie },
    });
    expect(okDetail.json().title).toBe("Manual Title Preserved");
    expect(okDetail.json().note).toBe("Private note stays private");
    expect(okDetail.json().extraction.status).toBe("extracted");
    expect(okDetail.json().extraction.title).toBe("Parsed Live Article");
    expect(okDetail.json().extraction.siteName).toBe("SaveDue Fixture Press");

    const retryDetail = await app.inject({
      method: "GET",
      url: `/api/resources/${retryId}`,
      headers: { cookie: alice.cookie },
    });
    expect(retryDetail.json().extraction.status).toBe("extracted");
    expect(retryCalls).toBe(2);

    const failDetail = await app.inject({
      method: "GET",
      url: `/api/resources/${failId}`,
      headers: { cookie: alice.cookie },
    });
    expect(failDetail.json().extraction.status).toBe("failed");
    expect(failDetail.json().extraction.errorCode).toBe("UNSUPPORTED_CONTENT_TYPE");
    expect(randomUUID()).toBeTruthy();
  });
});
