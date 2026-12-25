import type { Pool } from "pg";
import type { WorkerConfig } from "./config.js";
import { runWorkerBatch, runWorkerContinuous, type QueueRepositoryOps } from "./engine.js";
import type { WorkerLogger } from "./logger.js";
import type { JobHandlerRegistry } from "./registry.js";

export interface SuperviseWorkerRunOptions {
  pool: Pool;
  config: WorkerConfig;
  registry: JobHandlerRegistry;
  logger: WorkerLogger;
  signal?: AbortSignal;
  repo?: Partial<QueueRepositoryOps>;
  closePool?: (pool: Pool, maxWaitMs: number) => Promise<void>;
  finalisationAllowanceMs?: number;
  nowMs?: () => number;
  exitProcess?: (code: number) => never | void;
}

export interface SuperviseWorkerRunResult {
  exitCode: number;
  forceUnresolvedExit: boolean;
  hasUnresolvedWork: boolean;
}

/**
 * Shared production worker supervisor for `batch` and `continuous` modes (FIX-S8R3-02).
 *
 * Emits explicit structured lifecycle events so both production monitoring and
 * real child-process tests verify that the actual supervisor execution path ran
 * and forced termination on unresolved non-cooperative work.
 */
export async function superviseWorkerRun({
  pool,
  config,
  registry,
  logger,
  signal,
  repo,
  closePool,
  finalisationAllowanceMs,
  nowMs,
  exitProcess = (code) => process.exit(code),
}: SuperviseWorkerRunOptions): Promise<SuperviseWorkerRunResult> {
  const mode = config.WORKER_MODE === "batch" ? "batch" : "continuous";
  logger.info("worker.supervisor_started", {
    mode,
    workerId: config.WORKER_ID,
    concurrency: config.WORKER_CONCURRENCY,
    batchSize: config.WORKER_BATCH_SIZE,
  });

  let exitCode: number;
  let forceUnresolvedExit = false;
  let hasUnresolvedWork = false;

  try {
    if (mode === "batch") {
      const summary = await runWorkerBatch({
        pool,
        config,
        registry,
        logger,
        ...(signal ? { signal } : {}),
        ...(repo ? { repo } : {}),
        ...(finalisationAllowanceMs !== undefined ? { finalisationAllowanceMs } : {}),
        ...(nowMs ? { nowMs } : {}),
      });
      if (summary.hasUnresolvedWork) {
        hasUnresolvedWork = true;
        forceUnresolvedExit = true;
        exitCode = 1;
        logger.error("worker.unresolved_execution_exit", {
          mode: "batch",
          status: summary.status,
          unresolvedNonCooperative: summary.unresolvedNonCooperative,
        });
      } else {
        exitCode =
          summary.status === "shutdown_grace_exceeded" || summary.abandonedOnShutdown > 0 ? 1 : 0;
      }
      return { exitCode, forceUnresolvedExit, hasUnresolvedWork };
    }

    const summary = await runWorkerContinuous({
      pool,
      config,
      registry,
      logger,
      ...(signal ? { signal } : {}),
      ...(repo ? { repo } : {}),
      ...(finalisationAllowanceMs !== undefined ? { finalisationAllowanceMs } : {}),
      ...(nowMs ? { nowMs } : {}),
    });
    if (summary.hasUnresolvedWork) {
      hasUnresolvedWork = true;
      forceUnresolvedExit = true;
      exitCode = 1;
      logger.error("worker.unresolved_execution_exit", {
        mode: "continuous",
        status: summary.status,
        unresolvedNonCooperative: summary.totalUnresolvedNonCooperative,
      });
    } else {
      exitCode = summary.totalAbandonedOnShutdown > 0 ? 1 : 0;
    }
    return { exitCode, forceUnresolvedExit, hasUnresolvedWork };
  } finally {
    if (closePool) {
      await closePool(pool, forceUnresolvedExit ? 1500 : 3000);
    }
    if (forceUnresolvedExit) {
      exitProcess(1);
    }
  }
}
