import { loadRootEnv } from "@saved-resources/shared/env";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

async function start(): Promise<void> {
  loadRootEnv();
  const config = loadApiConfig();
  const app = buildApp(config);

  const onSigInt = () => void shutdown("SIGINT");
  const onSigTerm = () => void shutdown("SIGTERM");

  let isClosing = false;
  const shutdown = async (signal: string) => {
    if (isClosing) {
      return;
    }
    isClosing = true;
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    app.log.info({ signal }, "Shutting down API server");
    try {
      await app.close();
      process.exitCode = 0;
    } catch (error) {
      app.log.error(toSafeErrorMeta(error), "Error during API shutdown");
      process.exitCode = 1;
    }
  };

  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  await app.listen({
    host: config.API_HOST,
    port: config.API_PORT,
  });
}

start().catch((error: unknown) => {
  // Configuration validation errors are already sanitised by formatZodIssues
  // (field paths and reasons only, never raw env values).
  const isConfigError =
    error instanceof Error && error.message.startsWith("Invalid API configuration:");
  console.error(
    JSON.stringify({
      level: "fatal",
      service: "api",
      msg: "API failed to start",
      ...(isConfigError ? { error: error.message } : toSafeErrorMeta(error)),
    }),
  );
  process.exit(1);
});
