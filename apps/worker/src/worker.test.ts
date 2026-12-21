import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "./config.js";
import { createWorkerLogger } from "./logger.js";
import { runWorkerSmoke } from "./worker.js";

describe("loadWorkerConfig", () => {
  it("returns safe smoke-mode defaults", () => {
    expect(loadWorkerConfig({})).toEqual({
      NODE_ENV: "development",
      LOG_LEVEL: "info",
      WORKER_MODE: "smoke",
    });
  });

  it("rejects unsupported worker modes without echoing raw input", () => {
    const secretMode = "queue-secret-token";
    expect(() => loadWorkerConfig({ WORKER_MODE: secretMode })).toThrow(/WORKER_MODE/);
    expect(() => loadWorkerConfig({ WORKER_MODE: secretMode })).not.toThrow(/queue-secret-token/);
  });
});

describe("runWorkerSmoke", () => {
  it("executes bounded smoke lifecycle and accurately reports no queue configured", async () => {
    const lines: string[] = [];
    const logger = createWorkerLogger("info", (line) => lines.push(line));
    const result = await runWorkerSmoke({
      config: { NODE_ENV: "test", LOG_LEVEL: "info", WORKER_MODE: "smoke" },
      logger,
    });

    expect(result).toEqual({
      status: "completed",
      mode: "smoke",
      queueConfigured: false,
      processedJobs: 0,
    });

    const events = lines.map((line) => JSON.parse(line) as { event: string });
    expect(events.map((e) => e.event)).toEqual([
      "worker.starting",
      "worker.smoke_complete",
      "worker.stopped",
    ]);
  });

  it("handles pre-aborted shutdown signal cleanly", async () => {
    const lines: string[] = [];
    const logger = createWorkerLogger("info", (line) => lines.push(line));
    const controller = new AbortController();
    controller.abort();

    const result = await runWorkerSmoke({
      config: { NODE_ENV: "test", LOG_LEVEL: "info", WORKER_MODE: "smoke" },
      logger,
      signal: controller.signal,
    });

    expect(result.status).toBe("aborted");
    const events = lines.map((line) => JSON.parse(line) as { event: string });
    expect(events.map((e) => e.event)).toEqual([
      "worker.starting",
      "worker.aborted",
      "worker.stopped",
    ]);
  });
});
