import { performance } from "node:perf_hooks";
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
import { computeEffectiveBatchConfig, computeRemainingStageBudgetMs } from "./deadline-budget.js";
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

/**
 * Machine-readable control/outcome events that MUST ALWAYS be emitted on stdout
 * regardless of configured human-readable `LOG_LEVEL` (FIX-S19R2-04).
 */
const ALWAYS_EMIT_CONTROL_EVENTS = new Set([
  "worker.batch_complete",
  "worker.cleanup_complete",
  "worker.reminders_discovered",
  "worker.reminder_discovery_error",
  "worker.reminder_discovery_skipped_budget",
  "worker.auto_enrichment_reconciled",
  "worker.auto_enrichment_reconcile_error",
  "worker.auto_enrichment_reconcile_skipped_budget",
  "extraction.completed",
  "extraction.fetch_failed",
  "extraction.parse_failed",
  "extraction.terminal_record_error",
  "enrichment.completed",
  "enrichment.budget_denied",
  "enrichment.provider_failed",
  "enrichment.invalid_output",
  "enrichment.terminal_record_error",
  "notification.email_accepted",
  "notification.email_quota_deferred",
  "notification.email_max_attempts_exhausted",
  "notification.email_retryable_failure",
  "notification.email_permanent_failure",
  "notification.email_ambiguous",
  "notification.email_ambiguous_halted",
]);

function parseModeFlag(argv: readonly string[]): string | undefined {
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      return arg.slice("--mode=".length);
    }
  }
  return undefined;
}

async function openVerifiedWorkerPool(monotonicDeadlineMs?: number): Promise<Pool> {
  const baseDbConfig = loadWorkerDatabaseConfig(process.env);
  const initBudgetMs = computeRemainingStageBudgetMs({
    monotonicDeadlineMs,
    nowMs: performance.now(),
    stageCapMs: Math.max(baseDbConfig.connectTimeoutMs, 10_000),
  });
  if (monotonicDeadlineMs !== undefined && initBudgetMs < 500) {
    throw new Error("Worker database is not ready: insufficient end-to-end execution budget.");
  }
  const dbConfig =
    monotonicDeadlineMs !== undefined
      ? {
          ...baseDbConfig,
          connectTimeoutMs: Math.max(500, Math.min(baseDbConfig.connectTimeoutMs, initBudgetMs)),
          readinessTimeoutMs: Math.max(
            250,
            Math.min(baseDbConfig.readinessTimeoutMs, initBudgetMs),
          ),
        }
      : baseDbConfig;

  const expectedTarget = parseEffectiveConnectionTarget(dbConfig.connectionString);
  const pool = createDatabasePool(dbConfig, { applicationName: "saved-resources-worker" });
  try {
    await verifyConnectedDatabaseIdentity(pool, {
      expectedDatabase: expectedTarget.database,
      expectedRole: expectedTarget.username,
      requireRestricted: true,
    });
    const readinessBudgetMs = computeRemainingStageBudgetMs({
      monotonicDeadlineMs,
      nowMs: performance.now(),
      stageCapMs: dbConfig.readinessTimeoutMs,
    });
    if (monotonicDeadlineMs !== undefined && readinessBudgetMs < 250) {
      throw new Error("Worker database is not ready: insufficient end-to-end execution budget.");
    }
    const readiness = await checkDatabaseReadiness(pool, {
      timeoutMs: Math.max(250, readinessBudgetMs || dbConfig.readinessTimeoutMs),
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
  // Convert optional parent epoch deadline into a monotonic deadline immediately.
  const monotonicDeadlineMs =
    config.WORKER_DEADLINE_AT_MS !== undefined
      ? performance.now() + Math.max(0, config.WORKER_DEADLINE_AT_MS - Date.now())
      : undefined;
  const logger = createWorkerLogger(
    config.LOG_LEVEL,
    (line) => console.log(line),
    ALWAYS_EMIT_CONTROL_EVENTS,
  );
  const controller = new AbortController();
  let signalCount = 0;

  const onSignal = (signal: string) => {
    signalCount += 1;
    logger.warn("worker.signal", { signal, signalCount });
    if (!controller.signal.aborted) {
      controller.abort();
    } else if (signalCount >= 2) {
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
        pool = await openVerifiedWorkerPool(monotonicDeadlineMs);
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
    pool = await openVerifiedWorkerPool(monotonicDeadlineMs);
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
        rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
      });
      process.exitCode = 0;
      return;
    }

    // FIX-S19R2-02: Bound pre-batch crash recovery strictly within remaining end-to-end budget.
    const reconcileTimeoutMs = computeRemainingStageBudgetMs({
      monotonicDeadlineMs,
      nowMs: performance.now(),
      stageCapMs: 8_000,
      minUsableMs: 500,
    });
    if (reconcileTimeoutMs > 0) {
      try {
        const recovery = await reconcilePendingAutoEnrichments(
          pool,
          { serverAiAvailable: aiAdapter.isEnabled },
          { timeoutMs: reconcileTimeoutMs, signal: controller.signal },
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
    } else {
      logger.warn("worker.auto_enrichment_reconcile_skipped_budget", {
        remainingMs: computeRemainingStageBudgetMs({
          monotonicDeadlineMs,
          nowMs: performance.now(),
          stageCapMs: 8_000,
        }),
      });
    }

    // FIX-S19R2-02: Bound due-reminder discovery strictly within remaining end-to-end budget.
    let discoveryInFlight = false;
    const runDiscovery = async () => {
      if (discoveryInFlight) return;
      const discTimeoutMs = computeRemainingStageBudgetMs({
        monotonicDeadlineMs: config.WORKER_MODE === "continuous" ? undefined : monotonicDeadlineMs,
        nowMs: performance.now(),
        stageCapMs: 8_000,
        minUsableMs: 500,
      });
      if (discTimeoutMs === 0) {
        logger.warn("worker.reminder_discovery_skipped_budget", { remainingMs: 0 });
        return;
      }
      discoveryInFlight = true;
      try {
        const discovered = await discoverDueReminders(pool!, {
          batchSize: notifConfig.discoveryBatchSize,
          emailEnabled: reminderEmailAdapter.isEnabled,
          timeoutMs: discTimeoutMs,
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
    const baseEffectiveConfig =
      config.WORKER_MODE === "dispatch" ? { ...config, WORKER_MODE: "batch" as const } : config;

    let effectiveConfig = baseEffectiveConfig;
    if (baseEffectiveConfig.WORKER_MODE === "batch" && monotonicDeadlineMs !== undefined) {
      const budgetResult = computeEffectiveBatchConfig({
        baseConfig: baseEffectiveConfig,
        monotonicDeadlineMs,
        nowMs: performance.now(),
      });
      if (!budgetResult.canRun) {
        // Emit explicit machine-readable summary so parent dispatch never mistakes skipped run for success.
        logger.info("worker.batch_complete", {
          status: "budget_exhausted",
          claimed: 0,
          succeeded: 0,
          retried: 0,
          deadLettered: 0,
          timedOut: 0,
          leaseLost: 0,
          skippedStaleBeforeStart: 0,
          reclaimedExpired: 0,
          reclaimedDeadLettered: 0,
          abandonedOnBudget: 0,
          abandonedOnShutdown: 0,
          unresolvedNonCooperative: 0,
          hasUnresolvedWork: false,
          drainIncomplete: true,
          maxConcurrentHandlers: 0,
          maxOutstandingClaims: 0,
          durationMs: 0,
          rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
        });
        process.exitCode = 0;
        return;
      }
      effectiveConfig = budgetResult.effectiveConfig;
    }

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

    const boundedPoolClose = (p: Pool, maxWaitMs: number) =>
      closePoolBounded(
        p,
        monotonicDeadlineMs !== undefined ? Math.min(maxWaitMs, 1_500) : maxWaitMs,
      );

    let runResult;
    try {
      runResult = await superviseWorkerRun({
        pool,
        config: effectiveConfig,
        registry,
        logger,
        signal: controller.signal,
        closePool: boundedPoolClose,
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
      const cap = monotonicDeadlineMs !== undefined ? 1_500 : 3_000;
      await closePoolBounded(pool, Math.min(cap, Math.max(500, config.WORKER_SHUTDOWN_GRACE_MS)));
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
