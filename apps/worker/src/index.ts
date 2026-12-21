import { loadRootEnv } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import { loadWorkerConfig } from "./config.js";
import { createWorkerLogger } from "./logger.js";
import { runWorkerSmoke } from "./worker.js";

async function start(): Promise<void> {
  if (process.env.NODE_ENV !== "production") {
    loadRootEnv();
  }
  const config = loadWorkerConfig();
  const logger = createWorkerLogger(config.LOG_LEVEL);
  const controller = new AbortController();

  const onSignal = (signal: string) => {
    logger.warn("worker.signal", { signal });
    controller.abort();
  };

  const onSigInt = () => onSignal("SIGINT");
  const onSigTerm = () => onSignal("SIGTERM");

  process.once("SIGINT", onSigInt);
  process.once("SIGTERM", onSigTerm);

  try {
    await runWorkerSmoke({
      config,
      logger,
      signal: controller.signal,
    });
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
  }

  process.exitCode = 0;
}

start().catch((error: unknown) => {
  const isConfigError =
    error instanceof Error && error.message.startsWith("Invalid worker configuration:");
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: "worker",
      level: "fatal",
      event: "worker.startup_failed",
      ...(isConfigError ? { error: error.message } : toSafeErrorMeta(error)),
    }),
  );
  process.exit(1);
});
