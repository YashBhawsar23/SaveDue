import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "./config.js";
import { classifyJobError, PermanentJobError, TransientJobError } from "./errors.js";
import { createWorkerLogger } from "./logger.js";
import { createJobHandlerRegistry } from "./registry.js";
import { runWorkerSmoke } from "./worker.js";

describe("loadWorkerConfig", () => {
  it("returns safe smoke-mode defaults", () => {
    const cfg = loadWorkerConfig({});
    expect(cfg.NODE_ENV).toBe("development");
    expect(cfg.LOG_LEVEL).toBe("info");
    expect(cfg.WORKER_MODE).toBe("smoke");
    expect(cfg.WORKER_CONCURRENCY).toBe(1);
    expect(cfg.WORKER_BATCH_SIZE).toBe(10);
    expect(cfg.WORKER_ID.length).toBeGreaterThan(0);
  });

  it("rejects unsupported worker modes without echoing raw input", () => {
    const secretMode = "queue-secret-token";
    expect(() => loadWorkerConfig({ WORKER_MODE: secretMode })).toThrow(/WORKER_MODE/);
    expect(() => loadWorkerConfig({ WORKER_MODE: secretMode })).not.toThrow(/queue-secret-token/);
  });

  it("rejects unsafe concurrency, batch size, and lease/heartbeat ratios", () => {
    expect(() => loadWorkerConfig({ WORKER_CONCURRENCY: "99" })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => loadWorkerConfig({ WORKER_BATCH_SIZE: "500" })).toThrow(/WORKER_BATCH_SIZE/);
    expect(() =>
      loadWorkerConfig({
        WORKER_LEASE_DURATION_MS: "10000",
        WORKER_HEARTBEAT_INTERVAL_MS: "5000",
      }),
    ).toThrow(/heartbeatIntervalMs/);
    expect(() =>
      loadWorkerConfig({
        WORKER_POLL_INTERVAL_MS: "5000",
        WORKER_MAX_POLL_INTERVAL_MS: "1000",
      }),
    ).toThrow(/maxPollIntervalMs/);
  });
});

describe("classifyJobError & registry", () => {
  it("classifies errors into sanitised bounded codes without leaking messages", () => {
    expect(classifyJobError(new PermanentJobError("bad-input!", "secret token 123"))).toEqual({
      code: "BAD_INPUT",
      permanent: true,
    });
    expect(classifyJobError(new TransientJobError("rate_limit", "private url"))).toEqual({
      code: "RATE_LIMIT",
      permanent: false,
    });
    const abortErr = new Error("secret");
    abortErr.name = "AbortError";
    expect(classifyJobError(abortErr)).toEqual({ code: "HANDLER_TIMEOUT", permanent: false });
    expect(classifyJobError(new Error("raw password leak"))).toEqual({
      code: "UNHANDLED_JOB_ERROR",
      permanent: false,
    });
  });

  it("enforces explicit allowlist registration and rejects duplicates", () => {
    const registry = createJobHandlerRegistry();
    expect(registry.listTypes()).toEqual([]);
    const noop = async () => {};
    registry.register("test.synthetic", noop);
    expect(registry.has("test.synthetic")).toBe(true);
    expect(() => registry.register("test.synthetic", noop)).toThrow(/Duplicate/);
    expect(() => registry.register("INVALID TYPE", noop)).toThrow();
  });
});

describe("runWorkerSmoke", () => {
  it("executes bounded smoke lifecycle and accurately reports queue status", async () => {
    const lines: string[] = [];
    const logger = createWorkerLogger("info", (line) => lines.push(line));
    const result = await runWorkerSmoke({
      config: loadWorkerConfig({ NODE_ENV: "test", LOG_LEVEL: "info", WORKER_MODE: "smoke" }),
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
      config: loadWorkerConfig({ NODE_ENV: "test", LOG_LEVEL: "info", WORKER_MODE: "smoke" }),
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
