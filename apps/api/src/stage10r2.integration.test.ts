import { randomUUID } from "node:crypto";
import {
  assertSameTestDatabaseTarget,
  beginEnrichmentAttempt,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  failJobAttempt,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistEnrichmentSuccess,
  persistEnrichmentTerminalStatus,
  persistExtractionResult,
  reconcilePendingAutoEnrichments,
  runMigrationsUp,
  scheduleAutoEnrichment,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { ENRICHMENT_JOB_TYPE, EXTRACTION_JOB_TYPE } from "@saved-resources/shared";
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
const PASS = "Stage10R2_Strong_Pass_#2026";

describe("Stage 10-R2 — Generation-aware scheduling, deadlock-safe reconciliation & clean replacement (real PostgreSQL 18.6)", () => {
  let pool: Pool;
  let migPool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const prevAiEnv = process.env.AI_ENRICHMENT_ENABLED;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await migPool.query("DELETE FROM app.users WHERE email LIKE 's10r2-%@example.invalid'");
    await migPool.query(
      "DELETE FROM app.ai_usage_ledger WHERE window_kind IN ('global_minute','global_day','user_day','global_tokens_minute','global_tokens_day')",
    );
  };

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

  async function createResource(cookie: string, url: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie },
      payload: { url },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string; version: number }>();
  }

  async function finishExtraction(resourceId: string, text: string) {
    const jobs = await claimJobs(workerPool, {
      workerId: "w-s10r2-ext",
      batchSize: 10,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const job = jobs.find((j) => j.resourceId === resourceId)!;
    const gen = Number((job.payload as { generation: number }).generation);
    const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "w-s10r2-ext" };
    expect((await beginExtractionAttempt(workerPool, fence, resourceId, gen)).status).toBe("ready");
    expect(
      await persistExtractionResult(workerPool, fence, resourceId, gen, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 512,
        title: `Title gen ${gen}`,
        description: `Desc gen ${gen}`,
        siteName: "Example",
        language: "en",
        readableText: text,
        wordCount: text.split(/\s+/).length,
      }),
    ).toBe(true);
    await completeJobSucceeded(workerPool, fence);
    return gen;
  }

  beforeAll(async () => {
    process.env.AI_ENRICHMENT_ENABLED = "true";

    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-s10r2-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-s10r2-mig" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "saved-resources-s10r2-mig-ops" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
    });
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, {
      applicationName: "saved-resources-s10r2-worker",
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
        BETTER_AUTH_SECRET: "stage10r2_integration_ephemeral_secret_entropy_123",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        EMAIL_TRANSPORT: "memory",
        AUTH_RATE_LIMIT_ENABLED: "false",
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
  });

  afterAll(async () => {
    if (prevAiEnv === undefined) delete process.env.AI_ENRICHMENT_ENABLED;
    else process.env.AI_ENRICHMENT_ENABLED = prevAiEnv;

    await dbGuard.cleanup({
      closeResources: async () => {
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
        if (migPool) await closeDatabasePool(migPool);
      },
      destructiveCleanup: clearData,
    });
  });

  it("FIX-S10R2-01: generation-aware auto scheduling, manual completion dedup, non-pending protection, and queue_full retention", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice R2", "s10r2-a@example.invalid");
    const bob = await registerVerifySignIn("Bob OptOut", "s10r2-b@example.invalid");
    await enableAi(alice.cookie, true);

    // 1. Stale queued gen 1 does NOT suppress gen 2 auto scheduling (and cancels stale queued job cleanly under RLS).
    const r1 = await createResource(alice.cookie, "https://example.com/stale-gen");
    const extGen1 = await finishExtraction(
      r1.id,
      "Original extraction text generation one with enough characters.",
    );
    expect(extGen1).toBe(1);
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: r1.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("queued");

    // Simulate gen 2 extraction completing while gen 1 enrichment is still queued!
    await migPool.query(
      `UPDATE app.resource_extractions SET generation = 2, auto_enrichment_pending = true WHERE resource_id = $1`,
      [r1.id],
    );
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: r1.id,
        extractionGeneration: 2,
        serverAiAvailable: true,
      }),
    ).toBe("queued");

    const r1Jobs = await migPool.query<{ status: string; idempotency_key: string }>(
      `SELECT status, idempotency_key FROM app.background_jobs WHERE resource_id = $1 AND job_type = $2 ORDER BY created_at ASC`,
      [r1.id, ENRICHMENT_JOB_TYPE],
    );
    expect(r1Jobs.rows).toHaveLength(2);
    expect(r1Jobs.rows[0]?.status).toBe("cancelled");
    expect(r1Jobs.rows[0]?.idempotency_key).toContain(":x1:auto");
    expect(r1Jobs.rows[1]?.status).toBe("queued");
    expect(r1Jobs.rows[1]?.idempotency_key).toContain(":x2:auto");

    // 2. Running gen 1 worker cannot publish results once gen 2 extraction exists.
    const r2 = await createResource(alice.cookie, "https://example.com/running-stale");
    await finishExtraction(r2.id, "Generation one readable text for stale running worker test.");
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: r2.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("queued");
    const claimed = await claimJobs(workerPool, {
      workerId: "w-s10r2-stale",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const staleJob = claimed.find((j) => j.resourceId === r2.id)!;
    const stalePayload = staleJob.payload as { generation: number; enrichmentId: string };
    const staleFence = {
      jobId: staleJob.id,
      leaseToken: staleJob.leaseToken,
      workerId: "w-s10r2-stale",
    };
    expect(
      (
        await beginEnrichmentAttempt(workerPool, staleFence, r2.id, stalePayload.generation, 1, {
          expectedEnrichmentId: stalePayload.enrichmentId,
        })
      ).status,
    ).toBe("ready");

    // Bump extraction to gen 2 while gen 1 handler is running!
    await migPool.query(
      `UPDATE app.resource_extractions SET generation = 2, auto_enrichment_pending = true WHERE resource_id = $1`,
      [r2.id],
    );
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: r2.id,
        extractionGeneration: 2,
        serverAiAvailable: true,
      }),
    ).toBe("queued");
    expect(
      await persistEnrichmentSuccess(workerPool, staleFence, r2.id, stalePayload.generation, 1, {
        provider: "test-deterministic",
        model: "deterministic-fixture-v1",
        isSynthetic: true,
        expectedEnrichmentId: stalePayload.enrichmentId,
        output: {
          suggestedTitle: "Stale Gen 1 Leak",
          summary: "Must not persist.",
          purpose: "article",
          purposeDetail: null,
          categorySuggestions: [],
          tagSuggestions: [],
          nextActions: [],
          deadlineCandidates: [],
          uncertaintyNotes: [],
        },
      }),
    ).toBe(false);
    await failJobAttempt(workerPool, {
      ...staleFence,
      errorCode: "STALE_GENERATION",
      permanent: true,
      retryDelayMs: 0,
    });

    // 3. Manual enrichment completed before crash recovery -> NO duplicate automatic job!
    const r3 = await createResource(alice.cookie, "https://example.com/manual-first");
    await finishExtraction(r3.id, "Readable text enriched manually before reconciler runs.");
    const manualQ = await app.inject({
      method: "POST",
      url: `/api/resources/${r3.id}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(manualQ.statusCode).toBe(202);
    const manualEnrId = manualQ.json<{ enrichmentId: string }>().enrichmentId;
    const mJobs = await claimJobs(workerPool, {
      workerId: "w-s10r2-man",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const mJob = mJobs.find((j) => j.resourceId === r3.id)!;
    const mFence = { jobId: mJob.id, leaseToken: mJob.leaseToken, workerId: "w-s10r2-man" };
    await beginEnrichmentAttempt(workerPool, mFence, r3.id, 1, 1, {
      expectedEnrichmentId: manualEnrId,
    });
    await persistEnrichmentSuccess(workerPool, mFence, r3.id, 1, 1, {
      provider: "test-deterministic",
      model: "deterministic-fixture-v1",
      isSynthetic: true,
      expectedEnrichmentId: manualEnrId,
      output: {
        suggestedTitle: "Manual Completed Title",
        summary: "Manual completed summary.",
        purpose: "article",
        purposeDetail: null,
        categorySuggestions: [],
        tagSuggestions: [],
        nextActions: [],
        deadlineCandidates: [],
        uncertaintyNotes: [],
      },
    });
    await completeJobSucceeded(workerPool, mFence);
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: r3.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("already_completed");

    // 4. Concurrent scheduling admits at most 1 auto job & historical non-pending row returns not_pending.
    const r4 = await createResource(alice.cookie, "https://example.com/concurrent-auto");
    await finishExtraction(r4.id, "Readable text for concurrent automatic admission check.");
    const concurrentOutcomes = await Promise.all([
      scheduleAutoEnrichment(workerPool, {
        resourceId: r4.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
      scheduleAutoEnrichment(workerPool, {
        resourceId: r4.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
      scheduleAutoEnrichment(workerPool, {
        resourceId: r4.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ]);
    expect(concurrentOutcomes.filter((o) => o === "queued")).toHaveLength(1);

    const rHist = await createResource(alice.cookie, "https://example.com/historical");
    await finishExtraction(rHist.id, "Historical article with cleared pending marker.");
    await migPool.query(
      `UPDATE app.resource_extractions SET auto_enrichment_pending = false, auto_enrichment_checked_gen = 0 WHERE resource_id = $1`,
      [rHist.id],
    );
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rHist.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("not_pending");

    // 5. Opted-out user & disabled server produce zero enrichment jobs.
    const rOptOut = await createResource(bob.cookie, "https://example.com/bob-optout");
    await finishExtraction(rOptOut.id, "Bob opted out readable text for verification.");
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rOptOut.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("consent_required");

    // 6. Temporary queue_full preserves auto_enrichment_pending = true so retry succeeds later!
    const rSat = await createResource(alice.cookie, "https://example.com/queue-full");
    await finishExtraction(rSat.id, "Readable text queued while global queue is temporarily full.");
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rSat.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
        globalMaxPendingJobs: 1,
      }),
    ).toBe("queue_full");
    const pendingRow = await migPool.query<{ auto_enrichment_pending: boolean }>(
      `SELECT auto_enrichment_pending FROM app.resource_extractions WHERE resource_id = $1`,
      [rSat.id],
    );
    expect(pendingRow.rows[0]?.auto_enrichment_pending).toBe(true);
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rSat.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
        globalMaxPendingJobs: 50,
      }),
    ).toBe("queued");
  });

  it("FIX-S10R2-02: deadlock-free multi-user reconciliation under manual contention, concurrent workers, cancellation & least privilege", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Rec", "s10r2-rec-a@example.invalid");
    const bob = await registerVerifySignIn("Bob Rec", "s10r2-rec-b@example.invalid");
    await enableAi(alice.cookie, true);
    await enableAi(bob.cookie, true);

    const a1 = await createResource(alice.cookie, "https://example.com/rec-a1");
    await finishExtraction(a1.id, "Alice pending extraction one for deadlock safety test.");
    const b1 = await createResource(bob.cookie, "https://example.com/rec-b1");
    await finishExtraction(b1.id, "Bob pending extraction one for deadlock safety test.");
    const a2 = await createResource(alice.cookie, "https://example.com/rec-a2");
    await finishExtraction(a2.id, "Alice pending extraction two for deadlock safety test.");

    // Deterministic two-user contention: hold User B row lock while worker reconciles a1, b1, a2.
    const cManual = await pool.connect();
    let recPromise: ReturnType<typeof reconcilePendingAutoEnrichments> | undefined;
    try {
      await cManual.query("BEGIN");
      await cManual.query(`SELECT set_config('app.current_user_id', $1, true)`, [bob.userId]);
      await cManual.query(`SELECT id FROM app.users WHERE id = $1 FOR UPDATE`, [bob.userId]);

      recPromise = reconcilePendingAutoEnrichments(
        workerPool,
        { serverAiAvailable: true, batchSize: 10, perItemTimeoutMs: 4000 },
        { timeoutMs: 12_000 },
      );

      // Wait deterministically until:
      // 1. Candidate a1 (User A) has a committed enrichment job in app.background_jobs
      //    (proving a1's transaction committed & released advisory lock 910001002), AND
      // 2. The worker is blocked on User B's app.users row lock (via pg_locks.granted = false).
      let sawA1Committed = false;
      let sawLockWait = false;
      for (let i = 0; i < 200; i++) {
        if (!sawA1Committed) {
          const a1Job = await migPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM app.background_jobs WHERE resource_id = $1 AND job_type = $2 AND status = 'queued'`,
            [a1.id, ENRICHMENT_JOB_TYPE],
          );
          if ((a1Job.rows[0]?.cnt ?? 0) === 1) sawA1Committed = true;
        }
        if (sawA1Committed) {
          const waitCheck = await migPool.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt
             FROM pg_locks
             WHERE NOT granted
               AND locktype IN ('transactionid', 'tuple', 'advisory')`,
          );
          if ((waitCheck.rows[0]?.cnt ?? 0) > 0) {
            sawLockWait = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(sawA1Committed).toBe(true);
      expect(sawLockWait).toBe(true);

      // User B manual transaction now requests advisory lock 910001002 -> MUST NOT DEADLOCK (no 40P01)!
      await cManual.query(`SELECT pg_advisory_xact_lock(910001002)`);
      await cManual.query("COMMIT");
    } catch (err) {
      await cManual.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      cManual.release();
    }

    const recResult = await recPromise!;
    expect(recResult.failed).toBe(0);
    expect(recResult.scheduled).toBe(3);

    // Concurrent reconciliation by two workers creates zero duplicates.
    const c1 = await createResource(alice.cookie, "https://example.com/conc-r-1");
    await finishExtraction(c1.id, "Concurrent reconciler test resource one content.");
    const c2 = await createResource(bob.cookie, "https://example.com/conc-r-2");
    await finishExtraction(c2.id, "Concurrent reconciler test resource two content.");
    const [w1, w2] = await Promise.all([
      reconcilePendingAutoEnrichments(workerPool, { serverAiAvailable: true }),
      reconcilePendingAutoEnrichments(workerPool, { serverAiAvailable: true }),
    ]);
    expect(w1.scheduled + w2.scheduled).toBe(2);

    // Pre-aborted signal stops immediately without consuming pending markers.
    const d1 = await createResource(alice.cookie, "https://example.com/abort-rec");
    await finishExtraction(d1.id, "Pending extraction preserved when reconciliation is aborted.");
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await reconcilePendingAutoEnrichments(
      workerPool,
      { serverAiAvailable: true },
      { signal: ac.signal },
    );
    expect(abortedRes.aborted).toBe(true);
    expect(abortedRes.scheduled).toBe(0);
    const stillPending = await migPool.query<{ auto_enrichment_pending: boolean }>(
      `SELECT auto_enrichment_pending FROM app.resource_extractions WHERE resource_id = $1`,
      [d1.id],
    );
    expect(stillPending.rows[0]?.auto_enrichment_pending).toBe(true);

    // Worker least privilege: cannot directly INSERT jobs or call removed single-tx reconcile_auto_enrichments.
    await expect(
      workerPool.query(
        `INSERT INTO app.background_jobs (job_type, user_id, status, run_at, max_attempts, idempotency_key, payload)
         VALUES ('resource.enrich', $1, 'queued', now(), 1, $2, '{}'::jsonb)`,
        [alice.userId, `evil:${randomUUID()}`],
      ),
    ).rejects.toThrow();
    await expect(
      workerPool.query(`SELECT app.reconcile_auto_enrichments(true, 5, 10, 50, 3)`),
    ).rejects.toThrow();
  });

  it("FIX-S10R2-03: clears all obsolete AI output on manual & auto replacement, preserves accepted user edits, and fails closed without extraction", async () => {
    await clearData();
    const alice = await registerVerifySignIn("Alice Clean", "s10r2-clean@example.invalid");
    await enableAi(alice.cookie, true);

    const r = await createResource(alice.cookie, "https://example.com/replace-clean");
    await finishExtraction(r.id, "Generation one article content for clean replacement test.");
    const qA = await app.inject({
      method: "POST",
      url: `/api/resources/${r.id}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(qA.statusCode).toBe(202);
    const enrA = qA.json<{ enrichmentId: string }>().enrichmentId;

    const jobsA = await claimJobs(workerPool, {
      workerId: "w-s10r2-ca",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const jobA = jobsA.find((j) => j.resourceId === r.id)!;
    const fenceA = { jobId: jobA.id, leaseToken: jobA.leaseToken, workerId: "w-s10r2-ca" };
    await beginEnrichmentAttempt(workerPool, fenceA, r.id, 1, 1, { expectedEnrichmentId: enrA });
    await persistEnrichmentSuccess(workerPool, fenceA, r.id, 1, 1, {
      provider: "test-deterministic",
      model: "deterministic-fixture-v1",
      isSynthetic: true,
      expectedEnrichmentId: enrA,
      output: {
        suggestedTitle: "Accepted Title From A",
        summary: "Summary From A",
        purpose: "article",
        purposeDetail: "Detail From A",
        categorySuggestions: ["CatA"],
        tagSuggestions: ["taga"],
        nextActions: ["Action A"],
        deadlineCandidates: [],
        uncertaintyNotes: ["Note A"],
      },
    });
    await completeJobSucceeded(workerPool, fenceA);

    // Explicitly accept Title A onto the user-authored resource.
    const acceptA = await app.inject({
      method: "POST",
      url: `/api/resources/${r.id}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_title",
        expectedEnrichmentId: enrA,
        expectedVersion: r.version,
      },
    });
    expect(acceptA.statusCode).toBe(200);

    // Bypass cooldown for test and schedule manual enrichment B.
    await migPool.query(
      `UPDATE app.resource_enrichments SET requested_at = now() - interval '2 minutes' WHERE resource_id = $1`,
      [r.id],
    );
    const qB = await app.inject({
      method: "POST",
      url: `/api/resources/${r.id}/enrichment`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {},
    });
    expect(qB.statusCode).toBe(202);
    const enrB = qB.json<{ enrichmentId: string }>().enrichmentId;
    expect(enrB).not.toBe(enrA);

    // DB row itself AND API response must have zero A output immediately after scheduling B!
    const rawRowB = await migPool.query(
      `SELECT provider, model, prompt_version, schema_version, is_synthetic, suggested_title, summary, purpose, purpose_detail, category_suggestions, tag_suggestions, next_actions, deadline_candidates, uncertainty_notes, suggestion_reviews, started_at, completed_at
       FROM app.resource_enrichments WHERE resource_id = $1`,
      [r.id],
    );
    expect(rawRowB.rows[0]).toMatchObject({
      provider: null,
      model: null,
      prompt_version: null,
      schema_version: null,
      is_synthetic: false,
      suggested_title: null,
      summary: null,
      purpose: null,
      purpose_detail: null,
      category_suggestions: [],
      tag_suggestions: [],
      next_actions: [],
      deadline_candidates: [],
      uncertainty_notes: [],
      suggestion_reviews: {},
      started_at: null,
      completed_at: null,
    });

    const apiQueuedB = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${r.id}/enrichment`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(apiQueuedB.status).toBe("queued");
    expect(apiQueuedB.suggestedTitle).toBeNull();
    expect(apiQueuedB.summary).toBeNull();
    expect(apiQueuedB.provider).toBeNull();

    // Fail B -> API still shows zero A suggestions!
    const jobsB = await claimJobs(workerPool, {
      workerId: "w-s10r2-cb",
      batchSize: 5,
      leaseDurationMs: 10_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const jobB = jobsB.find((j) => j.resourceId === r.id)!;
    const fenceB = { jobId: jobB.id, leaseToken: jobB.leaseToken, workerId: "w-s10r2-cb" };
    await persistEnrichmentTerminalStatus(
      workerPool,
      fenceB,
      r.id,
      2,
      "failed",
      "PROVIDER_TIMEOUT",
      {
        expectedEnrichmentId: enrB,
      },
    );
    await failJobAttempt(workerPool, {
      ...fenceB,
      errorCode: "PROVIDER_TIMEOUT",
      permanent: true,
      retryDelayMs: 0,
    });
    const apiFailedB = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${r.id}/enrichment`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(apiFailedB.status).toBe("failed");
    expect(apiFailedB.suggestedTitle).toBeNull();
    expect(apiFailedB.summary).toBeNull();

    // Review against old enrichment A returns 409; accepted user title remains intact!
    const oldReview = await app.inject({
      method: "POST",
      url: `/api/resources/${r.id}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_description",
        expectedEnrichmentId: enrA,
        expectedVersion: acceptA.json<{ appliedVersion: number }>().appliedVersion,
      },
    });
    expect(oldReview.statusCode).toBe(409);

    const resourceRow = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${r.id}`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(resourceRow.title).toBe("Accepted Title From A");

    // Missing authoritative extraction row causes reviewEnrichmentSuggestion() to fail closed (409)!
    await migPool.query(`DELETE FROM app.resource_extractions WHERE resource_id = $1`, [r.id]);
    const noExtReview = await app.inject({
      method: "POST",
      url: `/api/resources/${r.id}/enrichment/suggestions`,
      headers: { origin: ORIGIN, cookie: alice.cookie },
      payload: {
        action: "apply_description",
        expectedEnrichmentId: enrB,
        expectedVersion: acceptA.json<{ appliedVersion: number }>().appliedVersion,
      },
    });
    expect(noExtReview.statusCode).toBe(409);

    // Also verify AUTOMATIC replacement clears ALL obsolete AI output & completing B returns ONLY B's output!
    const rAuto = await createResource(alice.cookie, "https://example.com/auto-replace-clean");
    await finishExtraction(rAuto.id, "Gen 1 readable content for automatic replacement clearing.");
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rAuto.id,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("queued");
    const ja = (
      await claimJobs(workerPool, {
        workerId: "w-s10r2-aa",
        batchSize: 5,
        leaseDurationMs: 10_000,
        supportedJobTypes: [ENRICHMENT_JOB_TYPE],
      })
    ).find((j) => j.resourceId === rAuto.id)!;
    const pa = ja.payload as { generation: number; enrichmentId: string };
    const fa = { jobId: ja.id, leaseToken: ja.leaseToken, workerId: "w-s10r2-aa" };
    await beginEnrichmentAttempt(workerPool, fa, rAuto.id, pa.generation, 1, {
      expectedEnrichmentId: pa.enrichmentId,
    });
    await persistEnrichmentSuccess(workerPool, fa, rAuto.id, pa.generation, 1, {
      provider: "test-deterministic",
      model: "deterministic-fixture-v1",
      isSynthetic: true,
      expectedEnrichmentId: pa.enrichmentId,
      output: {
        suggestedTitle: "Auto Old Title",
        summary: "Auto Old Summary",
        purpose: "article",
        purposeDetail: "Old detail",
        categorySuggestions: ["OldCat"],
        tagSuggestions: ["oldtag"],
        nextActions: ["Old action"],
        deadlineCandidates: [],
        uncertaintyNotes: ["Old note"],
      },
    });
    await completeJobSucceeded(workerPool, fa);

    // Trigger gen 2 auto replacement!
    await migPool.query(
      `UPDATE app.resource_extractions SET generation = 2, auto_enrichment_pending = true WHERE resource_id = $1`,
      [rAuto.id],
    );
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId: rAuto.id,
        extractionGeneration: 2,
        serverAiAvailable: true,
      }),
    ).toBe("queued");

    const rawAutoRow = await migPool.query(
      `SELECT provider, model, prompt_version, schema_version, is_synthetic, suggested_title, summary, purpose, purpose_detail, category_suggestions, tag_suggestions, next_actions, deadline_candidates, uncertainty_notes, suggestion_reviews, started_at, completed_at
       FROM app.resource_enrichments WHERE resource_id = $1`,
      [rAuto.id],
    );
    expect(rawAutoRow.rows[0]).toMatchObject({
      provider: null,
      model: null,
      prompt_version: null,
      schema_version: null,
      is_synthetic: false,
      suggested_title: null,
      summary: null,
      purpose: null,
      purpose_detail: null,
      category_suggestions: [],
      tag_suggestions: [],
      next_actions: [],
      deadline_candidates: [],
      uncertainty_notes: [],
      suggestion_reviews: {},
      started_at: null,
      completed_at: null,
    });

    // Complete B and verify ONLY B's output is returned!
    const jb = (
      await claimJobs(workerPool, {
        workerId: "w-s10r2-ab",
        batchSize: 5,
        leaseDurationMs: 10_000,
        supportedJobTypes: [ENRICHMENT_JOB_TYPE],
      })
    ).find((j) => j.resourceId === rAuto.id)!;
    const pb = jb.payload as { generation: number; enrichmentId: string };
    const fb = { jobId: jb.id, leaseToken: jb.leaseToken, workerId: "w-s10r2-ab" };
    await beginEnrichmentAttempt(workerPool, fb, rAuto.id, pb.generation, 2, {
      expectedEnrichmentId: pb.enrichmentId,
    });
    await persistEnrichmentSuccess(workerPool, fb, rAuto.id, pb.generation, 2, {
      provider: "test-deterministic",
      model: "deterministic-fixture-v1",
      isSynthetic: true,
      expectedEnrichmentId: pb.enrichmentId,
      output: {
        suggestedTitle: "Auto Fresh B Title",
        summary: "Auto Fresh B Summary",
        purpose: "documentation",
        purposeDetail: "Fresh B detail",
        categorySuggestions: ["FreshCat"],
        tagSuggestions: ["freshtag"],
        nextActions: ["Fresh action"],
        deadlineCandidates: [],
        uncertaintyNotes: [],
      },
    });
    await completeJobSucceeded(workerPool, fb);

    const apiAutoB = (
      await app.inject({
        method: "GET",
        url: `/api/resources/${rAuto.id}/enrichment`,
        headers: { cookie: alice.cookie },
      })
    ).json();
    expect(apiAutoB.status).toBe("completed");
    expect(apiAutoB.enrichmentId).toBe(pb.enrichmentId);
    expect(apiAutoB.suggestedTitle).toBe("Auto Fresh B Title");
    expect(apiAutoB.summary).toBe("Auto Fresh B Summary");
    expect(apiAutoB.categorySuggestions.map((c: { name: string }) => c.name)).toEqual(["FreshCat"]);
  });
});
