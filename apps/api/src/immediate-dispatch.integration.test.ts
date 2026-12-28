import {
  assertSameTestDatabaseTarget,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  inspectQueueStats,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";
import type { WorkerDispatchOutcome } from "./worker-dispatch.js";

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
const DISPATCH_SECRET = "dispatch_secret_with_strong_entropy_1234567890";
const METRICS_SECRET = "metrics_secret_with_strong_entropy_0987654321";
const PASS = "Immediate_Pass_Alpha_#199";

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for immediate worker dispatch");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("Hybrid immediate worker wake-up — real PostgreSQL integration", () => {
  let pool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedAuthEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];
  const workerModes: string[] = [];
  let shouldFailWorker = false;
  let workerGate: Promise<void> | null = null;

  const runWorkerFn = vi.fn(
    async ({
      mode,
      onEventLine,
    }: {
      mode: "batch" | "cleanup";
      onEventLine?: (line: string) => void;
    }): Promise<WorkerDispatchOutcome> => {
      workerModes.push(mode);
      if (workerGate) await workerGate;
      if (shouldFailWorker) {
        throw new Error("simulated dispatch crash");
      }
      onEventLine?.(
        JSON.stringify({
          event: "worker.batch_complete",
          status: "completed",
          claimed: 0,
          succeeded: 0,
          retried: 0,
          deadLettered: 0,
          timedOut: 0,
          leaseLost: 0,
          skippedStaleBeforeStart: 0,
          abandonedOnBudget: 0,
          abandonedOnShutdown: 0,
          unresolvedNonCooperative: 0,
          hasUnresolvedWork: false,
          drainIncomplete: false,
          rssMb: 80.1,
        }),
      );
      return { exitCode: 0, durationMs: 20, timedOut: false };
    },
  );

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 'imm-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) return raw.map((c) => String(c).split(";")[0]).join("; ");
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
    const verifyMsg = [...capturedAuthEmails].reverse().find((m) => m.to === email);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}&callbackURL=/verify-email?verified=true`,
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
    return { cookie, userId: (me.json() as { user: { id: string } }).user.id };
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-imm-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-imm-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-imm-worker-test" });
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
        BETTER_AUTH_SECRET: "immediate_dispatch_test_secret_0123456789abcdef",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        AUTH_RATE_LIMIT_ENABLED: "false",
        EMAIL_TRANSPORT: "memory",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
        RESOURCE_RATE_LIMIT_READ_MAX: "200",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        IMMEDIATE_WORKER_DISPATCH_ENABLED: "true",
        WORKER_IMMEDIATE_COALESCE_MS: "20",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS: "0",
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: METRICS_SECRET,
        AI_PROVIDER: "disabled",
      }),
      {
        databasePool: pool,
        workerPool,
        workerDispatch: { runWorkerFn },
        emailAdapter: {
          ...baseEmail,
          async send(message) {
            capturedAuthEmails.push({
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
        if (app) await app.close();
        if (workerPool) await closeDatabasePool(workerPool);
      },
      destructiveCleanup: clearData,
    });
  });

  it("wakes worker post-commit only for queued mutations, never blocks save response, survives wake-up failure, and enforces cross-account isolation", async () => {
    await clearData();
    workerModes.length = 0;
    runWorkerFn.mockClear();

    const alice = await registerVerifySignIn("Alice Imm", "imm-alice@example.invalid");
    const bob = await registerVerifySignIn("Bob Imm", "imm-bob@example.invalid");

    // 1. Save returns 201 immediately WITHOUT waiting on the gated worker!
    let releaseGate!: () => void;
    workerGate = new Promise<void>((r) => {
      releaseGate = r;
    });
    const saveRes = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/imm-save-1", title: "Saved Fast" },
    });
    expect(saveRes.statusCode).toBe(201);
    const res1 = saveRes.json();
    expect(res1.extraction.status).toBe("queued");

    // Verify durable job exists AND inspectQueueStats exposes dueByType cleanly.
    const qStats = await inspectQueueStats(workerPool);
    expect(qStats.due).toBeGreaterThanOrEqual(1);
    expect(qStats.dueByType?.["resource.extract"]).toBeGreaterThanOrEqual(1);

    await waitFor(() => runWorkerFn.mock.calls.length === 1);
    releaseGate();
    workerGate = null;
    await new Promise((r) => setTimeout(r, 40));

    // 2. Duplicate save (409), invalid URL (400), and query-bearing save (no auto-enqueue) DO NOT wake worker.
    const beforeIgnored = runWorkerFn.mock.calls.length;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { cookie: alice.cookie, origin: ORIGIN },
          payload: { url: "https://example.com/imm-save-1" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/resources",
          headers: { cookie: alice.cookie, origin: ORIGIN },
          payload: { url: "not-a-url" },
        })
      ).statusCode,
    ).toBe(400);
    const qSave = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/imm-query?token=keep" },
    });
    expect(qSave.statusCode).toBe(201);
    expect(qSave.json().extraction.status).toBe("not_requested");

    // 3. Unrelated PATCH (title edit) does NOT trigger wake-up.
    const titlePatch = await app.inject({
      method: "PATCH",
      url: `/api/resources/${res1.id}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { title: "Updated Title Only", expectedVersion: res1.version },
    });
    expect(titlePatch.statusCode).toBe(200);
    const res1v2 = titlePatch.json();

    // 4. Cross-account access: Bob cannot trigger extraction on Alice's resource (404).
    // When server AI is disabled, enrichment fails closed with 422 before revealing resource existence.
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/resources/${res1.id}/extraction`,
          headers: { cookie: bob.cookie, origin: ORIGIN },
          payload: { allowQueryParams: false },
        })
      ).statusCode,
    ).toBe(404);
    const bobEnrich = await app.inject({
      method: "POST",
      url: `/api/resources/${res1.id}/enrichment`,
      headers: { cookie: bob.cookie, origin: ORIGIN },
      payload: {},
    });
    expect(bobEnrich.statusCode).toBe(422);
    expect(bobEnrich.json().error.code).toBe("AI_DISABLED");

    // 5. AI disabled causes 422 with zero wake-ups for Alice as well.
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/resources/${res1.id}/enrichment`,
          headers: { cookie: alice.cookie, origin: ORIGIN },
          payload: {},
        })
      ).statusCode,
    ).toBe(422);

    await new Promise((r) => setTimeout(r, 80));
    expect(runWorkerFn.mock.calls.length).toBe(beforeIgnored);

    // 6. URL change requiring reprocessing DOES wake worker — even if worker dispatch fails,
    // the updated resource stays saved safely!
    shouldFailWorker = true;
    const urlPatch = await app.inject({
      method: "PATCH",
      url: `/api/resources/${res1.id}`,
      headers: { cookie: alice.cookie, origin: ORIGIN },
      payload: { url: "https://example.com/imm-save-1-updated", expectedVersion: res1v2.version },
    });
    expect(urlPatch.statusCode).toBe(200);
    expect(urlPatch.json().extraction.status).toBe("queued");
    await waitFor(() => runWorkerFn.mock.calls.length === beforeIgnored + 1);
    shouldFailWorker = false;

    // 7. Metrics endpoint reports both immediate wake-ups and live queue dueByType.
    const mRes = await app.inject({
      method: "GET",
      url: "/internal/ops/metrics",
      headers: { authorization: `Bearer ${METRICS_SECRET}` },
    });
    expect(mRes.statusCode).toBe(200);
    const metrics = mRes.json();
    expect(metrics.workerDispatch.bySource.immediate.runs).toBeGreaterThanOrEqual(2);
    expect(metrics.workerDispatch.infrastructureFailures).toBe(1);
    expect(metrics.queue.dueByType).toBeDefined();
    expect(JSON.stringify(metrics)).not.toContain("imm-alice@example.invalid");
    expect(JSON.stringify(metrics)).not.toContain("https://example.com/imm-save-1");
  });

  it("enforces cross-account AI enrichment isolation when AI is enabled (deterministic test provider, zero external calls)", async () => {
    const aiWakeups: string[] = [];
    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    const aiAuthEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];
    const aiApp = await buildApp(
      loadApiConfig({
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
        LOG_LEVEL: "silent",
        DATABASE_URL: testDbConfig.connectionString,
        BETTER_AUTH_SECRET: "immediate_ai_iso_test_secret_0123456789abcdef",
        APP_PUBLIC_ORIGIN: ORIGIN,
        API_PUBLIC_ORIGIN: ORIGIN,
        AUTH_RATE_LIMIT_ENABLED: "false",
        EMAIL_TRANSPORT: "memory",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
        RESOURCE_RATE_LIMIT_READ_MAX: "200",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        IMMEDIATE_WORKER_DISPATCH_ENABLED: "true",
        WORKER_IMMEDIATE_COALESCE_MS: "20",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        AI_PROVIDER: "test-deterministic",
      }),
      {
        databasePool: pool,
        workerPool,
        workerDispatch: {
          runWorkerFn: async ({ mode, onEventLine }) => {
            aiWakeups.push(mode);
            onEventLine?.(
              JSON.stringify({
                event: "worker.batch_complete",
                status: "completed",
                claimed: 0,
                succeeded: 0,
                retried: 0,
                deadLettered: 0,
                timedOut: 0,
                leaseLost: 0,
                skippedStaleBeforeStart: 0,
                abandonedOnBudget: 0,
                abandonedOnShutdown: 0,
                unresolvedNonCooperative: 0,
                hasUnresolvedWork: false,
                drainIncomplete: false,
                rssMb: 79.4,
              }),
            );
            return { exitCode: 0, durationMs: 15, timedOut: false };
          },
        },
        emailAdapter: {
          ...baseEmail,
          async send(message) {
            aiAuthEmails.push({
              to: message.to,
              ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
            });
            return { delivered: true, transport: "test-capture" };
          },
        },
      },
    );

    const signInAi = async (name: string, email: string) => {
      const su = await aiApp.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: ORIGIN },
        payload: { name, email, password: PASS, callbackURL: "/verify-email?verified=true" },
      });
      expect(su.statusCode).toBe(200);
      const msg = [...aiAuthEmails].reverse().find((m) => m.to === email);
      const tok = new URL(msg!.actionUrl!).searchParams.get("token");
      await aiApp.inject({
        method: "GET",
        url: `/api/auth/verify-email?token=${encodeURIComponent(tok!)}&callbackURL=/verify-email?verified=true`,
      });
      const si = await aiApp.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: ORIGIN },
        payload: { email, password: PASS },
      });
      expect(si.statusCode).toBe(200);
      const cookie = getSetCookie(si);
      const me = await aiApp.inject({ method: "GET", url: "/api/me", headers: { cookie } });
      return { cookie, userId: (me.json() as { user: { id: string } }).user.id };
    };

    try {
      await clearData();
      const alice = await signInAi("Alice AI", "imm-ai-alice@example.invalid");
      const bob = await signInAi("Bob AI", "imm-ai-bob@example.invalid");

      // Both opt in to AI enrichment so cross-account check tests ownership strictly.
      for (const u of [alice, bob]) {
        const pref = await aiApp.inject({
          method: "PATCH",
          url: "/api/ai/preferences",
          headers: { cookie: u.cookie, origin: ORIGIN },
          payload: { aiEnrichmentEnabled: true },
        });
        expect(pref.statusCode).toBe(200);
      }

      const save = await aiApp.inject({
        method: "POST",
        url: "/api/resources",
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: { url: "https://example.com/imm-ai-1", title: "Alice AI Doc" },
      });
      expect(save.statusCode).toBe(201);
      const aliceResId = save.json().id as string;
      await waitFor(() => aiWakeups.length === 1);
      aiWakeups.length = 0;

      // Complete Alice's extraction through the real worker lease fence with readable text.
      const claimed = await claimJobs(workerPool, {
        workerId: "imm-ai-test-worker",
        batchSize: 10,
        leaseDurationMs: 30_000,
        supportedJobTypes: ["resource.extract"],
      });
      const extJob = claimed.find((j) => j.resourceId === aliceResId);
      expect(extJob).toBeDefined();
      const fence = {
        jobId: extJob!.id,
        leaseToken: extJob!.leaseToken,
        workerId: "imm-ai-test-worker",
      };
      const generation = Number((extJob!.payload as { generation?: number }).generation ?? 1);
      const persisted = await persistExtractionResult(workerPool, fence, aliceResId, generation, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 512,
        title: "Alice Extracted Title",
        description: "Alice extracted summary for deterministic enrichment test.",
        siteName: "Example",
        language: "en",
        readableText:
          "Long enough deterministic article body content for SaveDue enrichment testing without calling any external AI provider.",
        wordCount: 16,
      });
      expect(persisted).toBe(true);
      expect(await completeJobSucceeded(workerPool, fence)).toBe(true);

      // Bob CANNOT request AI enrichment on Alice's resource -> 404, zero wake-ups!
      const bobReq = await aiApp.inject({
        method: "POST",
        url: `/api/resources/${aliceResId}/enrichment`,
        headers: { cookie: bob.cookie, origin: ORIGIN },
        payload: {},
      });
      expect(bobReq.statusCode).toBe(404);
      await new Promise((r) => setTimeout(r, 60));
      expect(aiWakeups).toHaveLength(0);

      // Alice CAN request AI enrichment -> 202 queued and wakes worker immediately!
      const aliceReq = await aiApp.inject({
        method: "POST",
        url: `/api/resources/${aliceResId}/enrichment`,
        headers: { cookie: alice.cookie, origin: ORIGIN },
        payload: {},
      });
      expect(aliceReq.statusCode).toBe(202);
      expect(aliceReq.json().status).toBe("queued");
      await waitFor(() => aiWakeups.length === 1);
    } finally {
      await aiApp.close();
    }
  });
});
