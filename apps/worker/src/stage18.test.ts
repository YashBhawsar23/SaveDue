import { loadWorkerDatabaseConfig } from "@saved-resources/database";
import { EXTRACTION_LIMITS, truncateTextBounded } from "@saved-resources/shared/extraction";
import { describe, expect, it, vi } from "vitest";
import { createGroqAiAdapter } from "./ai/adapters/groq.js";
import { runWorkerContinuous } from "./engine.js";
import { createJobHandlerRegistry } from "./registry.js";

describe("Stage 18 — Worker & resource-efficiency regressions", () => {
  it("W-04: loadWorkerDatabaseConfig never silently inherits DATABASE_POOL_MAX", () => {
    const cfg = loadWorkerDatabaseConfig({
      NODE_ENV: "development",
      DATABASE_WORKER_URL: "postgresql://worker:secret@127.0.0.1:55432/saved_resources_dev",
      DATABASE_POOL_MAX: "25",
    });
    expect(cfg.poolMax).toBe(3);

    const explicitCfg = loadWorkerDatabaseConfig({
      NODE_ENV: "development",
      DATABASE_WORKER_URL: "postgresql://worker:secret@127.0.0.1:55432/saved_resources_dev",
      DATABASE_POOL_MAX: "25",
      WORKER_DB_POOL_MAX: "5",
    });
    expect(explicitCfg.poolMax).toBe(5);
  });

  it("W-07: MAX_INFLIGHT_DNS stays below Node default UV_THREADPOOL_SIZE=4", () => {
    expect(EXTRACTION_LIMITS.MAX_INFLIGHT_DNS).toBeLessThan(4);
    expect(EXTRACTION_LIMITS.MAX_INFLIGHT_DNS).toBeGreaterThanOrEqual(1);
  });

  it("W-12: truncateTextBounded matches UTF-8 byte and code-point limits without splitting surrogate pairs", () => {
    // ASCII
    expect(truncateTextBounded("abcdef", 4)).toBe("abcd");
    // 2-byte UTF-8 (é)
    expect(truncateTextBounded("ééé", 10, 4)).toBe("éé");
    // 4-byte emoji surrogate pair
    expect(truncateTextBounded("a🚀b🚀", 3, 6)).toBe("a🚀b");
    expect(truncateTextBounded("🚀🚀", 5, 7)).toBe("🚀");
    // Trailing whitespace trimmed cleanly
    expect(truncateTextBounded("hello   world", 7)).toBe("hello");
  });

  it("W-10: Groq adapter cancels unread response bodies on non-2xx errors", async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const makeErrResponse = (status: number) => ({
      ok: false,
      status,
      headers: new Headers(),
      body: { cancel: cancelSpy },
    });

    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(makeErrResponse(401))
      .mockResolvedValueOnce(makeErrResponse(429))
      .mockResolvedValueOnce(makeErrResponse(503))
      .mockResolvedValueOnce(makeErrResponse(400));

    const adapter = createGroqAiAdapter({
      apiKey: "test-key",
      model: "llama-3.3-70b-versatile",
      timeoutMs: 2_000,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const input = {
      resourceId: "00000000-0000-4000-8000-000000000001",
      sourceUrl: "https://example.com/a",
      sourceHost: "example.com",
      extractedTitle: "Title",
      extractedDescription: "Description",
      siteName: "Example",
      language: "en",
      readableText: "Body text.",
      existingCategories: [],
      existingTags: [],
    };

    expect((await adapter.enrich(input, { timeoutMs: 2_000 })).ok).toBe(false);
    expect((await adapter.enrich(input, { timeoutMs: 2_000 })).ok).toBe(false);
    expect((await adapter.enrich(input, { timeoutMs: 2_000 })).ok).toBe(false);
    expect((await adapter.enrich(input, { timeoutMs: 2_000 })).ok).toBe(false);
    expect(cancelSpy).toHaveBeenCalledTimes(4);
  });

  it("W-03: runWorkerContinuous backs off when leases are reclaimed but nothing is claimed", async () => {
    const controller = new AbortController();
    let polls = 0;
    const sleepCalls: number[] = [];

    const summary = await runWorkerContinuous({
      pool: {} as never,
      registry: createJobHandlerRegistry(),
      config: {
        NODE_ENV: "test",
        WORKER_ID: "w-s18",
        WORKER_CONCURRENCY: 1,
        WORKER_BATCH_SIZE: 5,
        WORKER_POLL_INTERVAL_MS: 20,
        WORKER_MAX_POLL_INTERVAL_MS: 100,
        WORKER_BATCH_BUDGET_MS: 5_000,
        WORKER_LEASE_SECONDS: 30,
        WORKER_HEARTBEAT_INTERVAL_MS: 5_000,
        WORKER_SHUTDOWN_GRACE_MS: 1_000,
        WORKER_RETRY_BASE_DELAY_MS: 100,
        WORKER_RETRY_MAX_DELAY_MS: 1_000,
        WORKER_DB_TIMEOUT_MS: 2_000,
        WORKER_CLEANUP_BATCH_SIZE: 10,
        WORKER_CLEANUP_RETENTION_DAYS: 7,
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      signal: controller.signal,
      repo: {
        reclaimExpiredLeases: async () => {
          polls += 1;
          if (polls >= 3) controller.abort();
          return 2;
        },
        claimJobs: async () => [],
      },
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(summary.totalClaimed).toBe(0);
    // Must sleep with exponential backoff rather than spinning at 0ms delay!
    expect(sleepCalls.length).toBeGreaterThanOrEqual(2);
    expect(sleepCalls[0]).toBe(20);
    expect(sleepCalls[1]).toBe(40);
  });
});
