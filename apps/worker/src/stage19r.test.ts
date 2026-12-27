import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { WorkerConfig } from "./config.js";
import { computeEffectiveBatchConfig, computeRemainingStageBudgetMs } from "./deadline-budget.js";
import { runWorkerBatch } from "./engine.js";
import { createWorkerLogger } from "./logger.js";
import { createJobHandlerRegistry } from "./registry.js";

function makeConfig(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    WORKER_MODE: "batch",
    WORKER_ID: "s19r-test-worker",
    WORKER_CONCURRENCY: 1,
    WORKER_BATCH_SIZE: 5,
    WORKER_POLL_INTERVAL_MS: 200,
    WORKER_MAX_POLL_INTERVAL_MS: 1_000,
    WORKER_LEASE_DURATION_MS: 10_000,
    WORKER_HEARTBEAT_INTERVAL_MS: 2_000,
    WORKER_HANDLER_TIMEOUT_MS: 5_000,
    WORKER_BATCH_BUDGET_MS: 6_000,
    WORKER_MIN_CLAIM_BUDGET_MS: 4_000,
    WORKER_SHUTDOWN_GRACE_MS: 1_000,
    WORKER_RETRY_BASE_DELAY_MS: 100,
    WORKER_RETRY_MAX_DELAY_MS: 500,
    WORKER_RETRY_JITTER_RATIO: 0,
    WORKER_RETENTION_MAX_AGE_MS: 60_000,
    WORKER_CLEANUP_BATCH_SIZE: 10,
    ...overrides,
  };
}

describe("FIX-S19R-01 & FIX-S19R2-02 — end-to-end worker deadline & control logging", () => {
  it("subtracts slow startup and slow discovery time from remaining batch budget", () => {
    const deadlineMs = 48_000;
    // Simulate slow DB init (12s) + slow reconciliation (8s) + slow discovery (8s) = 28s elapsed -> 20s left.
    const elapsedAfterPreBatch = 28_000;
    expect(
      computeRemainingStageBudgetMs({
        monotonicDeadlineMs: deadlineMs,
        nowMs: 12_000,
        stageCapMs: 8_000,
        minUsableMs: 500,
      }),
    ).toBe(8_000);

    // Remaining 20s < minClaimBudgetMs (25s) -> MUST NOT claim work!
    const exhausted = computeEffectiveBatchConfig({
      baseConfig: makeConfig({
        WORKER_BATCH_BUDGET_MS: 48_000,
        WORKER_HANDLER_TIMEOUT_MS: 30_000,
        WORKER_MIN_CLAIM_BUDGET_MS: 25_000,
        WORKER_LEASE_DURATION_MS: 60_000,
        WORKER_HEARTBEAT_INTERVAL_MS: 15_000,
      }),
      monotonicDeadlineMs: deadlineMs,
      nowMs: elapsedAfterPreBatch,
    });
    expect(exhausted).toEqual({ canRun: false, remainingMs: 20_000, requiredMinMs: 25_000 });

    // Fast pre-batch (3s elapsed -> 45s left) -> runs with clamped 45s batch budget and 30s handler.
    const ok = computeEffectiveBatchConfig({
      baseConfig: makeConfig({
        WORKER_BATCH_BUDGET_MS: 48_000,
        WORKER_HANDLER_TIMEOUT_MS: 30_000,
        WORKER_MIN_CLAIM_BUDGET_MS: 25_000,
        WORKER_LEASE_DURATION_MS: 60_000,
        WORKER_HEARTBEAT_INTERVAL_MS: 15_000,
      }),
      monotonicDeadlineMs: deadlineMs,
      nowMs: 3_000,
    });
    expect(ok.canRun).toBe(true);
    if (ok.canRun) {
      expect(ok.effectiveConfig.WORKER_BATCH_BUDGET_MS).toBe(45_000);
      expect(ok.effectiveConfig.WORKER_HANDLER_TIMEOUT_MS).toBe(30_000);
    }
  });

  it("FIX-S19R2-04: always emits control events even when LOG_LEVEL=silent or error", () => {
    const emitted: string[] = [];
    const logger = createWorkerLogger(
      "silent",
      (line) => emitted.push(line),
      new Set(["worker.batch_complete", "worker.reminder_discovery_error"]),
    );
    logger.info("worker.debug_noise", { ignore: true });
    logger.info("worker.batch_complete", { status: "completed", claimed: 0 });
    logger.warn("worker.reminder_discovery_error", { code: "TIMEOUT" });
    expect(emitted).toHaveLength(2);
    expect(JSON.parse(emitted[0]!).event).toBe("worker.batch_complete");
    expect(JSON.parse(emitted[1]!).event).toBe("worker.reminder_discovery_error");
  });

  it("skips claiming a first job when remaining batch budget is below WORKER_MIN_CLAIM_BUDGET_MS", async () => {
    const claimJobs = vi.fn().mockResolvedValue([]);
    const events: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const logger = createWorkerLogger("info", (line) => {
      events.push(JSON.parse(line));
    });

    const summary = await runWorkerBatch({
      pool: {} as Pool,
      config: makeConfig({
        WORKER_BATCH_BUDGET_MS: 3_000,
        WORKER_HANDLER_TIMEOUT_MS: 2_500,
        WORKER_MIN_CLAIM_BUDGET_MS: 4_000,
      }),
      registry: createJobHandlerRegistry({}),
      logger,
      repo: {
        reclaimExpiredLeases: vi.fn().mockResolvedValue({ requeued: 0, deadLettered: 0 }),
        claimJobs,
      },
    });

    expect(claimJobs).not.toHaveBeenCalled();
    expect(summary.status).toBe("budget_exhausted");
    expect(events.some((e) => e.event === "worker.claim_skipped_insufficient_budget")).toBe(true);
    const batchDone = events.find((e) => e.event === "worker.batch_complete");
    expect(typeof (batchDone as { rssMb?: number } | undefined)?.rssMb).toBe("number");
  });

  it("completes a longer-running job and skips claiming a second job when insufficient budget remains", async () => {
    let clock = 0;
    const job1 = {
      id: "00000000-0000-0000-0000-000000000001",
      userId: "u1",
      resourceId: "00000000-0000-0000-0000-000000000011",
      jobType: "resource.extract",
      payload: {},
      attemptCount: 1,
      maxAttempts: 3,
      leaseToken: "lease-1",
      leaseExpiresAt: new Date(Date.now() + 10_000),
    };
    const claimJobs = vi.fn().mockResolvedValueOnce([job1]);
    const completeJobSucceeded = vi.fn().mockResolvedValue(true);

    const summary = await runWorkerBatch({
      pool: {} as Pool,
      config: makeConfig({
        WORKER_BATCH_BUDGET_MS: 40_000,
        WORKER_HANDLER_TIMEOUT_MS: 30_000,
        WORKER_MIN_CLAIM_BUDGET_MS: 25_000,
        WORKER_LEASE_DURATION_MS: 60_000,
        WORKER_HEARTBEAT_INTERVAL_MS: 15_000,
      }),
      nowMs: () => clock,
      registry: createJobHandlerRegistry({
        "resource.extract": async () => {
          clock += 20_000;
        },
      }),
      logger: createWorkerLogger("silent"),
      repo: {
        reclaimExpiredLeases: vi.fn().mockResolvedValue({ requeued: 0, deadLettered: 0 }),
        claimJobs,
        verifyClaimedJobFenceForStart: vi
          .fn()
          .mockResolvedValue({ valid: true, status: "running" }),
        renewJobLease: vi.fn().mockResolvedValue(true),
        completeJobSucceeded,
        failJobAttempt: vi.fn(),
      },
    });

    expect(summary.claimed).toBe(1);
    expect(summary.succeeded).toBe(1);
    expect(claimJobs).toHaveBeenCalledTimes(1);
    expect(completeJobSucceeded).toHaveBeenCalledTimes(1);
  });
});
