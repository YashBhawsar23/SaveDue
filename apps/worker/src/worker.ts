import type { WorkerConfig } from "./config.js";
import type { WorkerLogger } from "./logger.js";

export interface WorkerSmokeResult {
  status: "completed" | "aborted";
  mode: "smoke";
  queueConfigured: false;
  processedJobs: 0;
}

export interface RunWorkerOptions {
  config: WorkerConfig;
  logger: WorkerLogger;
  signal?: AbortSignal;
}

/**
 * Executes the Stage 01 bounded worker smoke lifecycle.
 * No durable job queue or background processing is configured yet (planned for Stage 08).
 */
export async function runWorkerSmoke({
  config,
  logger,
  signal,
}: RunWorkerOptions): Promise<WorkerSmokeResult> {
  logger.info("worker.starting", {
    mode: config.WORKER_MODE,
    nodeEnv: config.NODE_ENV,
    queueConfigured: false,
  });

  if (signal?.aborted) {
    logger.warn("worker.aborted", { reason: "shutdown_signal_received" });
    logger.info("worker.stopped", { status: "aborted" });
    return {
      status: "aborted",
      mode: "smoke",
      queueConfigured: false,
      processedJobs: 0,
    };
  }

  logger.info("worker.smoke_complete", {
    queueConfigured: false,
    processedJobs: 0,
    note: "No job queue is configured in Stage 01. Durable queue processing starts in Stage 08.",
  });

  logger.info("worker.stopped", { status: "completed" });

  return {
    status: "completed",
    mode: "smoke",
    queueConfigured: false,
    processedJobs: 0,
  };
}
