import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  assertSameTestDatabaseTarget,
  claimJobs,
  cleanupTerminalJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  enqueueJob,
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
import { loadWorkerConfig } from "../apps/worker/dist/config.js";
import { runWorkerBatch } from "../apps/worker/dist/engine.js";
import { createWorkerLogger } from "../apps/worker/dist/logger.js";
import { createJobHandlerRegistry } from "../apps/worker/dist/registry.js";
import { createVerifiedTestDbGuard } from "../tests/support/verified-test-db.ts";

/**
 * Live PostgreSQL 18.6 benchmark for Stage 08-R background job queue
 * (100-job and 1,000-job synthetic datasets on isolated test database).
 */
loadScopedEnvFile(".env.test");
const devEnvCheck = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testWorkerConfig = loadTestWorkerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigUrl);

function pct(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(2),
  );
}

async function runDataset(appPool, workerPool, workerPool2, count) {
  const userId = randomUUID();
  await withUserTransaction(appPool, userId, async (tx) => {
    await tx.query(
      "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, 'Bench', $2, true)",
      [userId, `s8r-bench-${count}-${userId.slice(0, 8)}@example.invalid`],
    );
  });

  // 1. Enqueue latency.
  const enqueueMs = [];
  const tEnqStart = performance.now();
  await withUserTransaction(appPool, userId, async (tx) => {
    for (let i = 0; i < count; i += 1) {
      const t0 = performance.now();
      await enqueueJob(tx, {
        userId,
        jobType: "bench.noop",
        idempotencyKey: `bench-${count}-${i}`,
        payload: { idx: i },
      });
      enqueueMs.push(performance.now() - t0);
    }
  });
  const totalEnqueueMs = performance.now() - tEnqStart;

  // 2. Concurrent claim test (40 jobs across 2 independent pools).
  const concStart = performance.now();
  const [cw1, cw2] = await Promise.all([
    claimJobs(workerPool, { workerId: "bench-w1", batchSize: 20, leaseDurationMs: 30_000 }),
    claimJobs(workerPool2, { workerId: "bench-w2", batchSize: 20, leaseDurationMs: 30_000 }),
  ]);
  const concClaimMs = performance.now() - concStart;
  const uniqueConcurrent = new Set([...cw1, ...cw2].map((j) => j.id)).size;

  // 3. Expired lease recovery timing.
  await workerPool.query(
    "UPDATE app.background_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE status = 'running'",
  );
  const reclaimStart = performance.now();
  const reclaimed = await reclaimExpiredLeases(workerPool, { limit: 100 });
  const reclaimMs = performance.now() - reclaimStart;

  // 4. End-to-end capacity-aware batch engine run (first 50 jobs for 100, 100 jobs for 1000).
  const engineSample = count === 100 ? 50 : 100;
  const invokedIds = new Map();
  const engineSummary = await runWorkerBatch({
    pool: workerPool,
    config: loadWorkerConfig({
      WORKER_MODE: "batch",
      WORKER_CONCURRENCY: "2",
      WORKER_BATCH_SIZE: String(engineSample),
      WORKER_LEASE_DURATION_MS: "30000",
      WORKER_HEARTBEAT_INTERVAL_MS: "10000",
      WORKER_HANDLER_TIMEOUT_MS: "10000",
      WORKER_BATCH_BUDGET_MS: "60000",
    }),
    registry: createJobHandlerRegistry({
      "bench.noop": async ({ job }) => {
        invokedIds.set(job.id, (invokedIds.get(job.id) ?? 0) + 1);
      },
    }),
    logger: createWorkerLogger("silent", () => {}),
  });
  const duplicateOrStaleInvocations = [...invokedIds.values()].filter((n) => n > 1).length;

  // 5. Remaining single-worker raw claim+complete drain throughput.
  const drainStart = performance.now();
  let drained = 0;
  while (true) {
    const batch = await claimJobs(workerPool, {
      workerId: "bench-drain",
      batchSize: 50,
      leaseDurationMs: 30_000,
    });
    if (batch.length === 0) break;
    for (const j of batch) {
      await completeJobSucceeded(workerPool, {
        jobId: j.id,
        leaseToken: j.leaseToken,
        workerId: "bench-drain",
      });
    }
    drained += batch.length;
  }
  const drainMs = performance.now() - drainStart;

  const size = (
    await workerPool.query(`
      SELECT
        pg_size_pretty(pg_relation_size('app.background_jobs')) AS table_size,
        pg_size_pretty(pg_indexes_size('app.background_jobs')) AS indexes_size,
        pg_size_pretty(pg_total_relation_size('app.background_jobs')) AS total_size
    `)
  ).rows[0];

  await cleanupTerminalJobs(workerPool, { olderThanMs: 1000, batchSize: 500 });
  await appPool.query("DELETE FROM app.users WHERE id = $1", [userId]);

  return {
    datasetSize: count,
    enqueueTotalMs: Number(totalEnqueueMs.toFixed(2)),
    enqueueP50Ms: pct(enqueueMs, 50),
    enqueueP95Ms: pct(enqueueMs, 95),
    concurrentClaim40Ms: Number(concClaimMs.toFixed(2)),
    concurrentDistinctClaimed: uniqueConcurrent,
    reclaimExpiredMs: Number(reclaimMs.toFixed(2)),
    reclaimedCount: reclaimed.requeued + reclaimed.deadLettered,
    engineBatch: {
      sampleSize: engineSample,
      status: engineSummary.status,
      succeeded: engineSummary.succeeded,
      durationMs: engineSummary.durationMs,
      jobsPerSec: Number(
        ((engineSummary.succeeded / Math.max(1, engineSummary.durationMs)) * 1000).toFixed(1),
      ),
      maxConcurrentHandlers: engineSummary.maxConcurrentHandlers,
      maxOutstandingClaims: engineSummary.maxOutstandingClaims,
      duplicateOrStaleInvocations,
    },
    rawClaimCompleteDrain: {
      drained,
      drainMs: Number(drainMs.toFixed(2)),
      jobsPerSec: Number(((drained / Math.max(1, drainMs)) * 1000).toFixed(1)),
    },
    storageSize: size,
    rssMB: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
    pgPoolTotalCount: workerPool.totalCount,
  };
}

async function main() {
  const dbGuard = createVerifiedTestDbGuard();
  let appPool;
  let workerPool;
  let workerPool2;
  try {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s8r-b-app" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigUrl },
          { applicationName: "sr-s8r-b-mig" },
        ),
      expectedRuntime: parseEffectiveConnectionTarget(testDbConfig.connectionString),
      expectedMigration: parseEffectiveConnectionTarget(testMigUrl),
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    appPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigUrl });
    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8r-b-w1" });
    workerPool2 = createDatabasePool(testWorkerConfig, { applicationName: "sr-s8r-b-w2" });
    const wTarget = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: wTarget.database,
      expectedRole: wTarget.username,
      requireRestricted: true,
    });

    const results = [
      await runDataset(appPool, workerPool, workerPool2, 100),
      await runDataset(appPool, workerPool, workerPool2, 1000),
    ];
    console.log(
      JSON.stringify({ node: process.version, platform: process.platform, results }, null, 2),
    );
  } finally {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([
          workerPool ? closeDatabasePool(workerPool) : Promise.resolve(),
          workerPool2 ? closeDatabasePool(workerPool2) : Promise.resolve(),
        ]);
      },
      destructiveCleanup: async () => {
        if (appPool) {
          dbGuard.assertVerified();
          await appPool.query(
            "DELETE FROM app.users WHERE email LIKE 's8r-bench-%@example.invalid'",
          );
        }
      },
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
