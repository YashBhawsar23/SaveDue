import { loadWorkerConfig } from "./config.js";
import { createWorkerLogger } from "./logger.js";
import { runWorkerSmoke } from "./worker.js";

async function start(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = createWorkerLogger(config.LOG_LEVEL);
  const controller = new AbortController();

  const onSignal = (signal: string) => {
    logger.warn("worker.signal", { signal });
    controller.abort();
  };

  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  await runWorkerSmoke({
    config,
    logger,
    signal: controller.signal,
  });

  process.exitCode = 0;
}

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup failure";
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: "worker",
      level: "fatal",
      event: "worker.startup_failed",
      error: message,
    }),
  );
  process.exit(1);
});
