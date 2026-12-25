import {
  checkDatabaseReadiness,
  cleanupExpiredAiUsageLedger,
  cleanupExpiredUnsubscribeTokens,
  cleanupOldNotificationQuotas,
  cleanupTerminalJobs,
  closeDatabasePool,
  createDatabasePool,
  discoverDueReminders,
  inspectQueueStats,
  loadWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  reconcilePendingAutoEnrichments,
  scheduleAutoEnrichment,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { Pool } from "pg";
import { loadAiWorkerConfig } from "./ai/config.js";
import { createEnrichmentHandler, ENRICHMENT_JOB_TYPE } from "./ai/handler.js";
import { createAiAdapterFromConfig } from "./ai/registry.js";
import { loadWorkerConfig } from "./config.js";
import { createExtractionHandler, EXTRACTION_JOB_TYPE } from "./extraction/handler.js";
import { createWorkerLogger } from "./logger.js";
import { loadNotificationWorkerConfig } from "./notifications/config.js";
import { createReminderEmailAdapter } from "./notifications/email-adapter.js";
import {
  NOTIFICATION_EMAIL_JOB_TYPE,
  NOTIFICATION_IN_APP_JOB_TYPE,
  createEmailNotificationHandler,
  createInAppNotificationHandler,
} from "./notifications/handler.js";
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
      requiredStageVersion: "stage-12",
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
    const aiConfig = loadAiWorkerConfig(process.env);
    const aiAdapter = createAiAdapterFromConfig(aiConfig);
    const notifConfig = loadNotificationWorkerConfig(process.env);
    const reminderEmailAdapter = createReminderEmailAdapter(notifConfig);
    const registry = createJobHandlerRegistry({
      [EXTRACTION_JOB_TYPE]: createExtractionHandler({
        pool,
        workerId: config.WORKER_ID,
        logger,
        onExtractionPersisted: async (info) => {
          const outcome = await scheduleAutoEnrichment(
            pool!,
            {
              resourceId: info.resourceId,
              extractionGeneration: info.generation,
              serverAiAvailable: aiAdapter.isEnabled,
            },
            {
              deadlineMs: info.deadlineMs,
              nowMs: info.nowMs,
              ...(info.signal ? { signal: info.signal } : {}),
            },
          );
          logger.info("extraction.auto_enrichment_evaluated", {
            extractionGeneration: info.generation,
            outcome,
          });
        },
      }),
      [ENRICHMENT_JOB_TYPE]: createEnrichmentHandler({
        pool,
        workerId: config.WORKER_ID,
        logger,
        adapter: aiAdapter,
        globalRpmLimit: aiConfig.globalRpmLimit,
        globalRpdLimit: aiConfig.globalRpdLimit,
        globalTpmLimit: aiConfig.globalTpmLimit,
        globalTpdLimit: aiConfig.globalTpdLimit,
        perUserDailyLimit: aiConfig.perUserDailyLimit,
        providerTimeoutMs: aiConfig.requestTimeoutMs,
      }),
      [NOTIFICATION_IN_APP_JOB_TYPE]: createInAppNotificationHandler({
        pool,
        workerId: config.WORKER_ID,
        logger,
      }),
      [NOTIFICATION_EMAIL_JOB_TYPE]: createEmailNotificationHandler({
        pool,
        workerId: config.WORKER_ID,
        logger,
        adapter: reminderEmailAdapter,
        appPublicOrigin: notifConfig.appPublicOrigin,
        globalHourlyLimit: notifConfig.globalHourlyEmailLimit,
        globalDailyLimit: notifConfig.globalDailyEmailLimit,
        perUserDailyLimit: notifConfig.perUserDailyEmailLimit,
        unsubscribeTtlDays: notifConfig.unsubscribeTtlDays,
        retryBaseDelayMs: config.WORKER_RETRY_BASE_DELAY_MS,
        retryMaxDelayMs: config.WORKER_RETRY_MAX_DELAY_MS,
        retryJitterRatio: config.WORKER_RETRY_JITTER_RATIO,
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
      const deletedLedger = await cleanupExpiredAiUsageLedger(
        pool,
        config.WORKER_CLEANUP_BATCH_SIZE,
      );
      const deletedEmailQuotas = await cleanupOldNotificationQuotas(
        pool,
        config.WORKER_CLEANUP_BATCH_SIZE,
      );
      const deletedUnsubTokens = await cleanupExpiredUnsubscribeTokens(
        pool,
        config.WORKER_CLEANUP_BATCH_SIZE,
      );
      logger.info("worker.cleanup_complete", {
        deleted,
        deletedAiUsageLedger: deletedLedger,
        deletedEmailQuotas,
        deletedUnsubTokens,
        olderThanMs: config.WORKER_RETENTION_MAX_AGE_MS,
        batchSize: config.WORKER_CLEANUP_BATCH_SIZE,
      });
      process.exitCode = 0;
      return;
    }

    // Bounded crash recovery for any newly extracted rows whose worker crashed
    // between persisting extraction and calling `scheduleAutoEnrichment()`.
    // Does NOT backfill historical rows (`auto_enrichment_pending = false`).
    try {
      const recovery = await reconcilePendingAutoEnrichments(
        pool,
        { serverAiAvailable: aiAdapter.isEnabled },
        { timeoutMs: 10_000, signal: controller.signal },
      );
      if (
        recovery.scheduled > 0 ||
        recovery.deferred > 0 ||
        recovery.failed > 0 ||
        recovery.aborted
      ) {
        logger.info("worker.auto_enrichment_reconciled", { ...recovery });
      }
    } catch (err) {
      logger.warn("worker.auto_enrichment_reconcile_error", { ...toSafeErrorMeta(err) });
    }

    // Bounded due-reminder discovery before claiming jobs so missed reminders after
    // restarts or hosting suspension are recovered atomically without per-reminder timers.
    let discoveryInFlight = false;
    const runDiscovery = async () => {
      if (discoveryInFlight) return;
      discoveryInFlight = true;
      try {
        const discovered = await discoverDueReminders(pool!, {
          batchSize: notifConfig.discoveryBatchSize,
          emailEnabled: reminderEmailAdapter.isEnabled,
          timeoutMs: 10_000,
          signal: controller.signal,
        });
        if (
          discovered.discoveredInApp > 0 ||
          discovered.discoveredEmail > 0 ||
          discovered.reopenedSuppressed > 0
        ) {
          logger.info("worker.reminders_discovered", { ...discovered });
        }
      } catch (err) {
        logger.warn("worker.reminder_discovery_error", { ...toSafeErrorMeta(err) });
      } finally {
        discoveryInFlight = false;
      }
    };

    await runDiscovery();

    // `dispatch` runs one bounded discovery + batch cycle (same engine semantics as `batch`).
    const effectiveConfig =
      config.WORKER_MODE === "dispatch" ? { ...config, WORKER_MODE: "batch" as const } : config;

    let discoveryTimer: NodeJS.Timeout | undefined;
    if (effectiveConfig.WORKER_MODE === "continuous") {
      discoveryTimer = setInterval(
        () => {
          if (!controller.signal.aborted && pool) {
            void runDiscovery();
          }
        },
        Math.max(5_000, effectiveConfig.WORKER_MAX_POLL_INTERVAL_MS),
      );
      discoveryTimer.unref();
    }

    let runResult;
    try {
      runResult = await superviseWorkerRun({
        pool,
        config: effectiveConfig,
        registry,
        logger,
        signal: controller.signal,
        closePool: closePoolBounded,
      });
    } finally {
      if (discoveryTimer) clearInterval(discoveryTimer);
    }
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
