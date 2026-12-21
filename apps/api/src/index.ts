import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";

async function start(): Promise<void> {
  const config = loadApiConfig();
  const app = buildApp(config);

  let isClosing = false;
  const shutdown = async (signal: string) => {
    if (isClosing) {
      return;
    }
    isClosing = true;
    app.log.info({ signal }, "Shutting down API server");
    try {
      await app.close();
      process.exitCode = 0;
    } catch (error) {
      app.log.error({ err: error }, "Error during API shutdown");
      process.exitCode = 1;
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({
    host: config.API_HOST,
    port: config.API_PORT,
  });
}

start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown startup failure";
  console.error(JSON.stringify({ level: "fatal", msg: "API failed to start", error: message }));
  process.exit(1);
});
