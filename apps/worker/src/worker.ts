import type { WorkerConfig } from "./config.js";
import type { WorkerLogger } from "./logger.js";

export interface WorkerSmokeResult {
  status: "completed" | "aborted";
  mode: "smoke";
  queueConfigured: boolean;
  processedJobs: 0;
}

export interface RunWorkerOptions {
  config: WorkerConfig;
  logger: WorkerLogger;
  signal?: AbortSignal;
  queueConfigured?: boolean;
}

/**
 * Executes the bounded worker smoke lifecycle (preserved for `npm run dev`
 * and startup health verification compatibility).
 */
export async function runWorkerSmoke({
  config,
  logger,
  signal,
  queueConfigured = false,
}: RunWorkerOptions): Promise<WorkerSmokeResult> {
  logger.info("worker.starting", {
    mode: config.WORKER_MODE,
    nodeEnv: config.NODE_ENV,
    queueConfigured,
  });

  if (signal?.aborted) {
    logger.warn("worker.aborted", { reason: "shutdown_signal_received" });
    logger.info("worker.stopped", { status: "aborted" });
    return {
      status: "aborted",
      mode: "smoke",
      queueConfigured,
      processedJobs: 0,
    };
  }

  logger.info("worker.smoke_complete", {
    queueConfigured,
    processedJobs: 0,
    note: queueConfigured
      ? "Durable PostgreSQL worker queue verified in smoke mode; no jobs claimed."
      : "No DATABASE_WORKER_URL provided; smoke completed without queue access.",
  });

  logger.info("worker.stopped", { status: "completed" });

  return {
    status: "completed",
    mode: "smoke",
    queueConfigured,
    processedJobs: 0,
  };
}
