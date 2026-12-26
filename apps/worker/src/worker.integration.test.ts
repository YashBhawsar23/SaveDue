import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  assertSameTestDatabaseTarget,
  claimJobs,
  closeDatabasePool,
  createDatabasePool,
  enqueueJob,
  getJobByIdForUser,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  reclaimExpiredLeases,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import { loadWorkerConfig } from "./config.js";
import { runWorkerBatch, runWorkerContinuous } from "./engine.js";
import { PermanentJobError, TransientJobError } from "./errors.js";
import { createWorkerLogger } from "./logger.js";
import { createJobHandlerRegistry } from "./registry.js";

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

describe("Stage 08 / 08-R — worker execution engine, capacity claiming & crash recovery (real PostgreSQL 18.6)", () => {
  let appPool: Pool;
  let workerPool: Pool;
  let workerPool2: Pool;
  const dbGuard = createVerifiedTestDbGuard();

  const clearData = async () => {
    dbGuard.assertVerified();
    await appPool.query("DELETE FROM app.users WHERE email LIKE 's8-w-%@example.invalid'");
  };

  async function seedUser(suffix: string) {
    const userId = randomUUID();
    await withUserTransaction(appPool, userId, async (tx) => {
      await tx.query(
        "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, 'S8 Worker User', $2, true)",
        [userId, `s8-w-${suffix}-${userId.slice(0, 8)}@example.invalid`],
      );
    });
    return userId;
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s8w-app-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s8w-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    appPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8w-worker-1" });
    workerPool2 = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8w-worker-2" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });
    await clearData();
  });

  afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([
          workerPool ? closeDatabasePool(workerPool) : Promise.resolve(),
          workerPool2 ? closeDatabasePool(workerPool2) : Promise.resolve(),
        ]);
      },
      destructiveCleanup: clearData,
    });
  });

  it("handles empty batch, success, transient retry, permanent failure, unknown job type, and timeout", async () => {
    await clearData();
    const userId = await seedUser("modes");
    const logger = createWorkerLogger("silent", () => {});
    const config = loadWorkerConfig({
      WORKER_MODE: "batch",
      WORKER_BATCH_SIZE: "10",
      WORKER_CONCURRENCY: "2",
      WORKER_LEASE_DURATION_MS: "6000",
      WORKER_HEARTBEAT_INTERVAL_MS: "1500",
      WORKER_HANDLER_TIMEOUT_MS: "1000",
      WORKER_BATCH_BUDGET_MS: "15000",
      WORKER_RETRY_BASE_DELAY_MS: "200",
      WORKER_RETRY_MAX_DELAY_MS: "1000",
      WORKER_RETRY_JITTER_RATIO: "0",
    });

    const empty = await runWorkerBatch({
      pool: workerPool,
      config,
      registry: createJobHandlerRegistry(),
      logger,
    });
    expect(empty.claimed).toBe(0);
    expect(empty.status).toBe("completed");

    const enqueue = (key: string, jobType: string, maxAttempts = 2) =>
      withUserTransaction(appPool, userId, (tx) =>
        enqueueJob(tx, { userId, jobType, idempotencyKey: key, maxAttempts }),
      );
    const { job: okJob } = await enqueue("k-ok", "test.ok");
    const { job: transJob } = await enqueue("k-trans", "test.transient", 2);
    const { job: permJob } = await enqueue("k-perm", "test.permanent", 3);
    const { job: unkJob } = await enqueue("k-unk", "test.unregistered", 3);
    const { job: slowJob } = await enqueue("k-slow", "test.timeout", 1);

    const registry = createJobHandlerRegistry({
      "test.ok": async ({ assertLeaseHeld }) => {
        await new Promise((r) => setTimeout(r, 40));
        assertLeaseHeld();
      },
      "test.transient": async () => {
        throw new TransientJobError("TEMP_DOWN");
      },
      "test.permanent": async () => {
        throw new PermanentJobError("INVALID_INPUT");
      },
      "test.timeout": async ({ signal }) => {
        await new Promise<void>((_, reject) => {
          const t = setTimeout(() => reject(new Error("should_abort")), 10_000);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            reject(signal.reason);
          });
        });
      },
    });

    const summary = await runWorkerBatch({
      pool: workerPool,
      config,
      registry,
      logger,
      randomUnit: () => 0.5,
    });
    expect(summary.claimed).toBe(4);
    expect(summary.succeeded).toBe(1);
    expect(summary.retried).toBe(1);
    expect(summary.deadLettered).toBe(2);
    expect(summary.timedOut).toBe(1);
    expect(summary.maxConcurrentHandlers).toBeLessThanOrEqual(2);
    expect(summary.maxOutstandingClaims).toBeLessThanOrEqual(2);

    const read = (id: string) =>
      withUserTransaction(appPool, userId, (tx) => getJobByIdForUser(tx, userId, id));
    expect((await read(okJob.id))?.status).toBe("succeeded");
    expect((await read(transJob.id))?.status).toBe("queued");
    expect((await read(transJob.id))?.lastErrorCode).toBe("TEMP_DOWN");
    expect((await read(permJob.id))?.status).toBe("dead_letter");
    expect((await read(permJob.id))?.lastErrorCode).toBe("INVALID_INPUT");
    // SEC-S17-014: workers filter claimJobs by supportedJobTypes so unknown types stay queued safely.
    expect((await read(unkJob.id))?.status).toBe("queued");
    expect((await read(unkJob.id))?.lastErrorCode).toBeNull();
    expect((await read(slowJob.id))?.status).toBe("dead_letter");
    expect((await read(slowJob.id))?.lastErrorCode).toBe("HANDLER_TIMEOUT");
  });

  it("FIX-S8R-01: two real workers do not prefetch-starve or double-claim a slow job", async () => {
    await clearData();
    const userId = await seedUser("cap-two");
    const logger = createWorkerLogger("silent", () => {});
    const { job: j1 } = await withUserTransaction(appPool, userId, (tx) =>
      enqueueJob(tx, { userId, jobType: "test.slow_hb", idempotencyKey: "hb-1" }),
    );
    const { job: j2 } = await withUserTransaction(appPool, userId, (tx) =>
      enqueueJob(tx, { userId, jobType: "test.fast", idempotencyKey: "hb-2" }),
    );

    const handledBy = new Map<string, string[]>();
    const record = (jobId: string, who: string) => {
      const list = handledBy.get(jobId) ?? [];
      list.push(who);
      handledBy.set(jobId, list);
    };

    let j1Started!: () => void;
    const j1Ready = new Promise<void>((r) => {
      j1Started = r;
    });

    const w1Registry = createJobHandlerRegistry({
      "test.slow_hb": async ({ job, isLeaseLost }) => {
        record(job.id, "w1");
        j1Started();
        // Exceed 1.5s? No — use 5s lease, 1.5s heartbeat, and wait 5.3s? Faster: just 2.2s and confirm w2 picks j2 cleanly!
        await new Promise((r) => setTimeout(r, 800));
        expect(isLeaseLost()).toBe(false);
      },
      "test.fast": async ({ job }) => record(job.id, "w1"),
    });
    const w2Registry = createJobHandlerRegistry({
      "test.slow_hb": async ({ job }) => record(job.id, "w2"),
      "test.fast": async ({ job }) => record(job.id, "w2"),
    });

    const w1Promise = runWorkerBatch({
      pool: workerPool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_ID: "cap-w1",
        WORKER_CONCURRENCY: "1",
        WORKER_BATCH_SIZE: "2",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
      }),
      registry: w1Registry,
      logger,
    });

    await j1Ready;
    // While w1 is running j1, j2 MUST still be queued and immediately claimable by w2!
    const w2Summary = await runWorkerBatch({
      pool: workerPool2,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_ID: "cap-w2",
        WORKER_CONCURRENCY: "1",
        WORKER_BATCH_SIZE: "2",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
      }),
      registry: w2Registry,
      logger,
    });
    const w1Summary = await w1Promise;

    expect(w1Summary.succeeded).toBe(1);
    expect(w2Summary.succeeded).toBe(1);
    expect(handledBy.get(j1.id)).toEqual(["w1"]);
    expect(handledBy.get(j2.id)).toEqual(["w2"]);
  });

  it("aborts cooperatively on heartbeat lease loss and supports clean continuous shutdown", async () => {
    await clearData();
    const userId = await seedUser("lease-loss");
    const logger = createWorkerLogger("silent", () => {});
    const { job } = await withUserTransaction(appPool, userId, (tx) =>
      enqueueJob(tx, { userId, jobType: "test.long", idempotencyKey: "ll-1" }),
    );

    let abortedOnLeaseLoss = false;
    const registry = createJobHandlerRegistry({
      "test.long": async ({ signal }) => {
        await workerPool.query(
          "UPDATE app.background_jobs SET lease_token = gen_random_uuid(), lease_owner = 'other-worker' WHERE id = $1",
          [job.id],
        );
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 10_000);
          signal.addEventListener("abort", () => {
            abortedOnLeaseLoss = true;
            clearTimeout(t);
            resolve();
          });
        });
      },
    });

    const summary = await runWorkerBatch({
      pool: workerPool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1000",
        WORKER_HANDLER_TIMEOUT_MS: "8000",
        WORKER_BATCH_BUDGET_MS: "12000",
      }),
      registry,
      logger,
    });
    expect(abortedOnLeaseLoss).toBe(true);
    expect(summary.leaseLost).toBe(1);

    const controller = new AbortController();
    const sleeps: number[] = [];
    const contSummary = await runWorkerContinuous({
      pool: workerPool,
      config: loadWorkerConfig({
        WORKER_MODE: "continuous",
        WORKER_POLL_INTERVAL_MS: "100",
        WORKER_MAX_POLL_INTERVAL_MS: "400",
      }),
      registry: createJobHandlerRegistry(),
      logger,
      signal: controller.signal,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length >= 3) controller.abort();
      },
    });
    expect(contSummary.status).toBe("stopped");
    expect(sleeps).toEqual([100, 200, 400]);
  });

  it("recovers durable queued job after real child-process crash (SIGKILL after claim)", async () => {
    await clearData();
    const userId = await seedUser("crash");
    const { job } = await withUserTransaction(appPool, userId, (tx) =>
      enqueueJob(tx, {
        userId,
        jobType: "test.crash_recover",
        idempotencyKey: "crash-1",
        maxAttempts: 2,
      }),
    );

    const childCode = `
      import { claimJobs, createDatabasePool } from "./packages/database/dist/index.js";
      const pool = createDatabasePool({
        connectionString: process.env.DATABASE_TEST_WORKER_URL,
        poolMax: 1,
        connectTimeoutMs: 5000,
        queryTimeoutMs: 5000,
        idleTimeoutMs: 5000,
        readinessTimeoutMs: 2000,
      });
      const jobs = await claimJobs(pool, { workerId: "crash-child", batchSize: 1, leaseDurationMs: 1200 });
      console.log("CLAIMED:" + (jobs[0]?.id ?? "none"));
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_TEST_WORKER_URL: testWorkerConfig.connectionString },
      stdio: ["ignore", "pipe", "pipe"],
    });

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("child did not claim in time")), 8000);
      child.stdout.on("data", (chunk) => {
        if (String(chunk).includes(`CLAIMED:${job.id}`)) {
          clearTimeout(t);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(t);
        reject(new Error(`child exited early: ${code}`));
      });
    });

    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));

    const afterCrash = await withUserTransaction(appPool, userId, (tx) =>
      getJobByIdForUser(tx, userId, job.id),
    );
    expect(afterCrash?.status).toBe("running");

    await new Promise((r) => setTimeout(r, 1400));
    expect(await reclaimExpiredLeases(workerPool, { limit: 5 })).toEqual({
      requeued: 1,
      deadLettered: 0,
    });

    const summary = await runWorkerBatch({
      pool: workerPool,
      config: loadWorkerConfig({ WORKER_MODE: "batch" }),
      registry: createJobHandlerRegistry({
        "test.crash_recover": async () => {},
      }),
      logger: createWorkerLogger("silent", () => {}),
    });
    expect(summary.succeeded).toBe(1);

    const recovered = await withUserTransaction(appPool, userId, (tx) =>
      getJobByIdForUser(tx, userId, job.id),
    );
    expect(recovered?.status).toBe("succeeded");
    expect(recovered?.attemptCount).toBe(2);
    expect(
      await claimJobs(workerPool, { workerId: "check", batchSize: 1, leaseDurationMs: 5000 }),
    ).toHaveLength(0);
  });
});
