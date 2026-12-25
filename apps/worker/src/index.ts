import {
  checkDatabaseReadiness,
  cleanupTerminalJobs,
  closeDatabasePool,
  createDatabasePool,
  inspectQueueStats,
  loadWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { Pool } from "pg";
import { loadWorkerConfig } from "./config.js";
import { createExtractionHandler, EXTRACTION_JOB_TYPE } from "./extraction/handler.js";
import { createWorkerLogger } from "./logger.js";
import { createJobHandlerRegistry } from "./registry.js";
import { superviseWorkerRun } from "./supervisor.js";
import { runWorkerSmoke } from "./worker.js";

function parseModeFlag(argv: readonly string[]): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      return arg.slice("--mode=".length);
    }
  }
  return undefined;
}

async function openVerifiedWorkerPool(): Promise<Pool> {
  const dbConfig = loadWorkerDatabaseConfig(process.env);
  const expectedTarget = parseEffectiveConnectionTarget(dbConfig.connectionString);
  const pool = createDatabasePool(dbConfig, { applicationName: "saved-resources-worker" });
  try {
    await verifyConnectedDatabaseIdentity(pool, {
      expectedDatabase: expectedTarget.database,
      expectedRole: expectedTarget.username,
      requireRestricted: true,
    });
    const readiness = await checkDatabaseReadiness(pool, {
      timeoutMs: dbConfig.readinessTimeoutMs,
      requiredStageVersion: "stage-09",
    });
    if (!readiness.ready) {
      throw new Error(`Worker database is not ready: ${readiness.reason}`);
    }
    return pool;
  } catch (err) {
    await closeDatabasePool(pool).catch(() => {});
    throw err;
  }
}

async function closePoolBounded(pool: Pool, maxWaitMs = 3000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      closeDatabasePool(pool).catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function start(): Promise<void> {
  // Never auto-load `.env.admin`, `.env.migrate`, or `.env.test`!
  // Only load optional `.env.worker` outside production.
  if (process.env.NODE_ENV !== "production") {
    loadScopedEnvFile(".env.worker");
  }

  const modeOverride = parseModeFlag(process.argv.slice(2));
  const config = loadWorkerConfig(process.env, { ...(modeOverride ? { modeOverride } : {}) });
  const logger = createWorkerLogger(config.LOG_LEVEL);
  const controller = new AbortController();
  let signalCount = 0;

  const onSignal = (signal: string) => {
    signalCount += 1;
    logger.warn("worker.signal", { signal, signalCount });
    if (!controller.signal.aborted) {
      controller.abort();
    } else if (signalCount >= 2) {
      // Second signal escalates cleanly in the CLI supervisor entrypoint.
      logger.error("worker.forced_exit_repeated_signal", { signal });
      process.exit(130);
    }
  };

  const onSigInt = () => onSignal("SIGINT");
  const onSigTerm = () => onSignal("SIGTERM");

  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  let pool: Pool | undefined;
  try {
    if (config.WORKER_MODE === "smoke") {
      if (process.env.DATABASE_WORKER_URL?.trim()) {
        pool = await openVerifiedWorkerPool();
      }
      const res = await runWorkerSmoke({
        config,
        logger,
        signal: controller.signal,
        queueConfigured: Boolean(pool),
      });
      process.exitCode = res.status === "aborted" ? 130 : 0;
      return;
    }

    // Batch, continuous, inspect, and cleanup modes strictly require explicit DATABASE_WORKER_URL.
    pool = await openVerifiedWorkerPool();
    const registry = createJobHandlerRegistry({
      [EXTRACTION_JOB_TYPE]: createExtractionHandler({
        pool,
        workerId: config.WORKER_ID,
        logger,
      }),
    });

    if (config.WORKER_MODE === "inspect") {
      const stats = await inspectQueueStats(pool);
      logger.info("worker.queue_stats", { ...stats });
      process.exitCode = 0;
      return;
    }

    if (config.WORKER_MODE === "cleanup") {
      const deleted = await cleanupTerminalJobs(pool, {
        olderThanMs: config.WORKER_RETENTION_MAX_AGE_MS,
        batchSize: config.WORKER_CLEANUP_BATCH_SIZE,
      });
      logger.info("worker.cleanup_complete", {
        deleted,
        olderThanMs: config.WORKER_RETENTION_MAX_AGE_MS,
        batchSize: config.WORKER_CLEANUP_BATCH_SIZE,
      });
      process.exitCode = 0;
      return;
    }

    const runResult = await superviseWorkerRun({
      pool,
      config,
      registry,
      logger,
      signal: controller.signal,
      closePool: closePoolBounded,
    });
    pool = undefined;
    process.exitCode = runResult.exitCode;
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    if (pool) {
      await closePoolBounded(pool, 3000);
    }
  }
}

start().catch((error: unknown) => {
  const isSafeMessage =
    error instanceof Error &&
    (error.message.startsWith("Invalid worker configuration:") ||
      error.message.startsWith("Invalid DATABASE_WORKER_URL") ||
      error.message.startsWith("Invalid production DATABASE_URL:") ||
      error.message.startsWith("Connected ") ||
      error.message.startsWith("Worker database is not ready:"));
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: "worker",
      level: "fatal",
      event: "worker.startup_failed",
      ...(isSafeMessage ? { error: error.message } : toSafeErrorMeta(error)),
    }),
  );
  process.exit(1);
});
