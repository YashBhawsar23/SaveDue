import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadApiConfig } from "./config.js";
import { createApiMetricsCollector, readContainerMemorySnapshot } from "./metrics.js";
import { registerWorkerDispatchRoutes, type WorkerDispatchOutcome } from "./worker-dispatch.js";

const DISPATCH_SECRET = "dispatch_secret_with_strong_entropy_1234567890";
const METRICS_SECRET = "metrics_secret_with_strong_entropy_0987654321";

function batchSummaryLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: "worker.batch_complete",
    status: "completed",
    claimed: 1,
    succeeded: 1,
    retried: 0,
    deadLettered: 0,
    timedOut: 0,
    leaseLost: 0,
    skippedStaleBeforeStart: 0,
    abandonedOnBudget: 0,
    abandonedOnShutdown: 0,
    unresolvedNonCooperative: 0,
    hasUnresolvedWork: false,
    drainIncomplete: false,
    rssMb: 82.4,
    ...overrides,
  });
}

function cleanupSummaryLine(deleted = 2): string {
  return JSON.stringify({
    event: "worker.cleanup_complete",
    deleted,
    deletedAiUsageLedger: 0,
    deletedEmailQuotas: 0,
    deletedUnsubTokens: 0,
    rssMb: 71.2,
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for coordinator condition");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("Production reliability — immediate worker coordination & container metrics", () => {
  const apps: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()!.close();
    }
    vi.restoreAllMocks();
  });

  it("defaults IMMEDIATE_WORKER_DISPATCH_ENABLED based on WORKER_DISPATCH_ENABLED and allows explicit rollback override", () => {
    const off = loadApiConfig({ NODE_ENV: "test" });
    expect(off.IMMEDIATE_WORKER_DISPATCH_ENABLED).toBe(false);

    const onDefault = loadApiConfig({
      NODE_ENV: "test",
      WORKER_DISPATCH_ENABLED: "true",
      WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
    });
    expect(onDefault.IMMEDIATE_WORKER_DISPATCH_ENABLED).toBe(true);

    const rollback = loadApiConfig({
      NODE_ENV: "test",
      WORKER_DISPATCH_ENABLED: "true",
      WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
      IMMEDIATE_WORKER_DISPATCH_ENABLED: "false",
    });
    expect(rollback.IMMEDIATE_WORKER_DISPATCH_ENABLED).toBe(false);
  });

  it("coalesces concurrent immediate wake-ups into one execution and never loses wake-ups arriving mid-batch", async () => {
    let runCount = 0;
    let releaseFirstRun!: () => void;
    const firstRunGate = new Promise<void>((r) => {
      releaseFirstRun = r;
    });

    const runWorkerFn = vi.fn(
      async ({
        onEventLine,
      }: {
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        runCount += 1;
        if (runCount === 1) {
          await firstRunGate;
        }
        onEventLine?.(batchSummaryLine());
        return { exitCode: 0, durationMs: 42, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: METRICS_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "30",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        WORKER_IMMEDIATE_MAX_FOLLOW_UPS: "3",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    // Three saves within the coalesce window -> 1 scheduled run + 2 coalesced.
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "scheduled",
    });
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "coalesced",
    });
    expect(controller.requestImmediateWakeup("extraction_requested")).toEqual({
      accepted: true,
      status: "coalesced",
    });

    await waitFor(() => runCount === 1);
    expect(runWorkerFn).toHaveBeenCalledTimes(1);

    // Wake-up arriving during active batch MUST be queued, never dropped!
    expect(controller.requestImmediateWakeup("enrichment_requested")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });
    expect(controller.requestImmediateWakeup("resource_url_changed")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });

    releaseFirstRun();
    await waitFor(() => runCount === 2 && !controller.getStats().running);
    expect(runWorkerFn).toHaveBeenCalledTimes(2);

    const stats = controller.getStats();
    expect(stats.bySource.immediate.runs).toBe(2);
    expect(stats.bySource.immediate.wakeupRequests).toBe(5);
    expect(stats.bySource.immediate.coalescedWakeups).toBe(4);
    expect(stats.bySource.immediate.followUpRuns).toBe(1);
    expect(stats.bySource.immediate.pendingWakeup).toBe(false);
    expect(stats.bySource.scheduled.runs).toBe(0);
  });

  it("chains bounded follow-up batches on drainIncomplete and caps follow-ups cleanly", async () => {
    const runWorkerFn = vi.fn(
      async ({
        onEventLine,
      }: {
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        onEventLine?.(batchSummaryLine({ drainIncomplete: true }));
        return { exitCode: 0, durationMs: 25, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        WORKER_IMMEDIATE_MAX_FOLLOW_UPS: "2",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    controller.requestImmediateWakeup("resource_created");
    // 1 initial + 2 follow-ups = 3 total, then stops (no infinite loop!).
    await waitFor(
      () => controller.getStats().bySource.immediate.runs === 3 && !controller.getStats().running,
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(runWorkerFn).toHaveBeenCalledTimes(3);
    expect(controller.getStats().bySource.immediate.followUpRuns).toBe(2);
  });

  it("stops bounded immediate follow-up chain even when a new save arrives during the final follow-up, then resumes after idle", async () => {
    let runCount = 0;
    let releaseFinalRun!: () => void;
    const finalGate = new Promise<void>((r) => {
      releaseFinalRun = r;
    });
    const runWorkerFn = vi.fn(
      async ({
        onEventLine,
      }: {
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        runCount += 1;
        if (runCount === 2) {
          await finalGate;
        }
        onEventLine?.(batchSummaryLine({ drainIncomplete: runCount <= 2 }));
        return { exitCode: 0, durationMs: 15, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        WORKER_IMMEDIATE_MAX_FOLLOW_UPS: "1",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    controller.requestImmediateWakeup("resource_created");
    // Run 1 (initial) -> drainIncomplete -> Run 2 (followUpCount === maxFollowUps === 1).
    await waitFor(() => runCount === 2 && controller.getStats().running);

    // Save arriving during the final allowed follow-up is NOT looped indefinitely;
    // slot releases cleanly so scheduled cleanup cannot be starved.
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });
    releaseFinalRun();
    await waitFor(() => !controller.getStats().running);
    await new Promise((r) => setTimeout(r, 80));
    expect(runCount).toBe(2);
    expect(controller.getStats().bySource.immediate.followUpChainCount).toBe(0);
    expect(controller.getStats().bySource.immediate.pendingWakeup).toBe(false);
    expect(controller.getStats().bySource.immediate.wakeupsDeferredToSchedule).toBe(1);
    expect(controller.getStats().bySource.immediate.lastDeferredReason).toBe("follow_up_limit");

    // Once idle, the next fresh save starts a new immediate chain normally.
    controller.requestImmediateWakeup("resource_created");
    await waitFor(() => runCount === 3 && !controller.getStats().running);
  });

  it("prioritizes scheduled cleanup over repeated incoming saves and resumes immediate work after cleanup completes", async () => {
    let runIndex = 0;
    let releaseFirstImmediate!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirstImmediate = r;
    });
    const observedOrder: string[] = [];

    const runWorkerFn = vi.fn(
      async ({
        mode,
        onEventLine,
      }: {
        mode: "batch" | "cleanup";
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        runIndex += 1;
        observedOrder.push(mode);
        if (runIndex === 1) {
          await firstGate;
          // Signal drainIncomplete so an unprioritized coordinator would immediately chain another batch!
          onEventLine?.(batchSummaryLine({ drainIncomplete: true }));
        } else if (mode === "cleanup") {
          onEventLine?.(cleanupSummaryLine(4));
        } else {
          onEventLine?.(batchSummaryLine({ drainIncomplete: false }));
        }
        return { exitCode: 0, durationMs: 20, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_DISPATCH_MIN_INTERVAL_MS: "60000",
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
      scheduledPriorityHoldMs: 5_000,
    });

    // Start immediate batch #1.
    controller.requestImmediateWakeup("resource_created");
    await waitFor(() => runIndex === 1 && controller.getStats().running);

    // Unauthenticated call must NEVER reserve priority.
    const unauth = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      payload: { mode: "cleanup" },
    });
    expect(unauth.statusCode).toBe(401);
    expect(controller.getStats().bySource.scheduled.priorityReservations).toBe(0);

    // Scheduled cleanup arrives mid-batch -> gets 409 WITH priorityReserved: true & Retry-After.
    const overlap = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "cleanup" },
    });
    expect(overlap.statusCode).toBe(409);
    expect(overlap.headers["retry-after"]).toBe("10");
    expect(overlap.json()).toMatchObject({
      status: "already_running",
      mode: "cleanup",
      priorityReserved: true,
      retryAfterSeconds: 10,
    });

    // Repeated incoming user saves arrive while cleanup is waiting.
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });
    expect(controller.requestImmediateWakeup("extraction_requested")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });

    // Release active immediate batch: slot MUST stay yielded to scheduled cleanup!
    releaseFirstImmediate();
    await waitFor(() => !controller.getStats().running);
    await new Promise((r) => setTimeout(r, 60));
    expect(observedOrder).toEqual(["batch"]);
    expect(controller.getStats().bySource.scheduled.pendingPriorityMode).toBe("cleanup");
    expect(controller.getStats().bySource.immediate.pendingWakeup).toBe(true);
    expect(controller.getStats().bySource.immediate.lastDeferredReason).toBe("scheduled_priority");

    // Additional save arriving during reserved window still yields cleanly.
    controller.requestImmediateWakeup("enrichment_requested");
    await new Promise((r) => setTimeout(r, 40));
    expect(observedOrder).toEqual(["batch"]);

    // Lower-priority scheduled batch MUST NOT consume the active cleanup reservation!
    const stolenBatchAttempt = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "batch" },
    });
    expect(stolenBatchAttempt.statusCode).toBe(409);
    expect(stolenBatchAttempt.headers["retry-after"]).toBe("10");
    expect(stolenBatchAttempt.json()).toMatchObject({
      status: "cleanup_priority_reserved",
      mode: "batch",
      reservedMode: "cleanup",
      priorityReserved: true,
      retryAfterSeconds: 10,
    });
    expect(observedOrder).toEqual(["batch"]);
    expect(controller.getStats().bySource.scheduled.pendingPriorityMode).toBe("cleanup");
    expect(controller.getStats().bySource.scheduled.priorityYieldedBatch).toBe(1);

    // Scheduled cleanup retry acquires the slot immediately and succeeds!
    const cleanupRes = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "cleanup" },
    });
    expect(cleanupRes.statusCode).toBe(200);
    expect(cleanupRes.json().status).toBe("completed");
    expect(observedOrder.slice(0, 2)).toEqual(["batch", "cleanup"]);

    // Pending immediate wake-up resumes automatically after scheduled cleanup completes!
    await waitFor(() => observedOrder.length === 3 && !controller.getStats().running);
    expect(observedOrder).toEqual(["batch", "cleanup", "batch"]);
    const finalStats = controller.getStats();
    expect(finalStats.bySource.scheduled.priorityReservations).toBe(1);
    expect(finalStats.bySource.scheduled.priorityReservationsFulfilled).toBe(1);
    expect(finalStats.bySource.scheduled.pendingPriorityMode).toBeNull();
    expect(finalStats.bySource.immediate.pendingWakeup).toBe(false);
  });

  it("expires abandoned scheduled priority reservations safely and resumes deferred immediate work", async () => {
    let runCount = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const runWorkerFn = vi.fn(
      async ({
        onEventLine,
      }: {
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        runCount += 1;
        if (runCount === 1) await firstGate;
        onEventLine?.(batchSummaryLine());
        return { exitCode: 0, durationMs: 15, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
      scheduledPriorityHoldMs: 120,
    });

    controller.requestImmediateWakeup("resource_created");
    await waitFor(() => runCount === 1 && controller.getStats().running);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/internal/worker/dispatch",
          headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
          payload: { mode: "cleanup" },
        })
      ).statusCode,
    ).toBe(409);
    controller.requestImmediateWakeup("resource_created");
    releaseFirst();

    // Old scheduler never retries: after 120ms reservation expires and immediate work resumes.
    await waitFor(() => runCount === 2 && !controller.getStats().running, 1_500);
    const stats = controller.getStats();
    expect(stats.bySource.scheduled.priorityReservationsExpired).toBe(1);
    expect(stats.bySource.scheduled.pendingPriorityMode).toBeNull();
  });

  it("aborts active immediate worker and clears queued follow-up on graceful shutdown", async () => {
    let seenSignal: AbortSignal | undefined;
    let releaseWorker!: () => void;
    const gate = new Promise<void>((r) => {
      releaseWorker = r;
    });
    const runWorkerFn = vi.fn(
      async ({
        signal,
        onEventLine,
      }: {
        signal: AbortSignal;
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        seenSignal = signal;
        await gate;
        onEventLine?.(batchSummaryLine());
        return { exitCode: 0, durationMs: 20, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    controller.requestImmediateWakeup("resource_created");
    await waitFor(() => runWorkerFn.mock.calls.length === 1 && controller.getStats().running);
    expect(controller.requestImmediateWakeup("enrichment_requested")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });

    await app.close();
    expect(seenSignal?.aborted).toBe(true);
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: false,
      reason: "closed",
    });

    releaseWorker();
    await new Promise((r) => setTimeout(r, 80));
    expect(runWorkerFn).toHaveBeenCalledTimes(1);
    expect(controller.getStats().bySource.immediate.pendingWakeup).toBe(false);
  });

  it("remains backwards compatible with old scheduler payloads and response expectations", async () => {
    const runWorkerFn = vi.fn(
      async ({
        mode,
        onEventLine,
      }: {
        mode: "batch" | "cleanup";
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        onEventLine?.(mode === "cleanup" ? cleanupSummaryLine(1) : batchSummaryLine());
        return { exitCode: 0, durationMs: 12, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    // Old scheduler sends {} (defaults to batch), { mode: "batch" }, and { mode: "cleanup" }.
    const resDefault = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: {},
    });
    expect(resDefault.statusCode).toBe(200);
    const body = resDefault.json();
    expect(body).toMatchObject({
      status: "completed",
      mode: "batch",
      durationMs: 12,
      jobs: {
        batchStatus: "completed",
        cleanupComplete: false,
        summaryValid: true,
        claimed: 1,
        succeeded: 1,
      },
    });
    expect(typeof body.requestId).toBe("string");

    const resCleanup = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "cleanup" },
    });
    expect(resCleanup.statusCode).toBe(200);
    expect(resCleanup.json()).toMatchObject({
      status: "completed",
      mode: "cleanup",
      jobs: { cleanupComplete: true, batchStatus: null, summaryValid: true },
    });
  });

  it("does not loop on failed immediate runs and applies failure cooldown", async () => {
    let clock = 100_000;
    let releaseFail!: () => void;
    const failGate = new Promise<void>((r) => {
      releaseFail = r;
    });
    const runWorkerFn = vi.fn(async (): Promise<WorkerDispatchOutcome> => {
      await failGate;
      return { exitCode: 1, durationMs: 50, timedOut: false };
    });

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
        WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS: "30000",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
      nowMs: () => clock,
      scheduledPriorityHoldMs: 120,
    });

    controller.requestImmediateWakeup("resource_created");
    await waitFor(() => runWorkerFn.mock.calls.length === 1 && controller.getStats().running);
    // Queue a wake-up mid-run before the worker exits non-zero.
    controller.requestImmediateWakeup("extraction_requested");
    releaseFail();
    await waitFor(() => !controller.getStats().running);

    // Mid-run wake-up is explicitly recorded as deferred to failure cooldown / scheduled recovery.
    expect(controller.getStats().bySource.immediate.wakeupsDeferredToSchedule).toBe(1);
    expect(controller.getStats().bySource.immediate.lastDeferredReason).toBe("failure_cooldown");

    // Another wake-up inside the 30s failure cooldown MUST be deferred (not immediately looped).
    controller.requestImmediateWakeup("resource_created");
    await new Promise((r) => setTimeout(r, 60));
    expect(runWorkerFn).toHaveBeenCalledTimes(1);
    const stats = controller.getStats();
    expect(stats.infrastructureFailures).toBe(1);
    expect(stats.bySource.immediate.wakeupsDeferredCooldown).toBeGreaterThanOrEqual(1);
    clock += 31_000;
  });

  it("keeps immediate batch cooldown isolated from scheduled cleanup while preventing overlap (409) and external spam (429)", async () => {
    let clock = 1_000_000;
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>((r) => {
      releaseCleanup = r;
    });

    const runWorkerFn = vi.fn(
      async ({
        mode,
        onEventLine,
      }: {
        mode: "batch" | "cleanup";
        onEventLine?: (line: string) => void;
      }): Promise<WorkerDispatchOutcome> => {
        if (mode === "cleanup") {
          await cleanupGate;
          onEventLine?.(cleanupSummaryLine(3));
        } else {
          onEventLine?.(batchSummaryLine());
        }
        return { exitCode: 0, durationMs: 30, timedOut: false };
      },
    );

    const app = Fastify({ logger: false });
    apps.push(app);
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        OPS_METRICS_ENABLED: "true",
        OPS_METRICS_SECRET: METRICS_SECRET,
        WORKER_DISPATCH_MIN_INTERVAL_MS: "60000",
        WORKER_IMMEDIATE_COALESCE_MS: "10",
        WORKER_IMMEDIATE_MIN_INTERVAL_MS: "0",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
      nowMs: () => clock,
      scheduledPriorityHoldMs: 120,
    });

    // Immediate batch completes right before scheduled cleanup arrives.
    controller.requestImmediateWakeup("resource_created");
    await waitFor(
      () => controller.getStats().bySource.immediate.runs === 1 && !controller.getStats().running,
    );

    // Scheduled cleanup MUST succeed immediately (NOT hit 429 cooldown from immediate batch!).
    clock += 5_000;
    const cleanupPromise = app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "cleanup" },
    });
    await waitFor(() => controller.getStats().running);

    // While cleanup runs, overlapping scheduled call gets 409 (reserving priority) and immediate wake-up queues cleanly!
    const overlapRes = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "batch" },
    });
    expect(overlapRes.statusCode).toBe(409);
    expect(overlapRes.json().priorityReserved).toBe(true);
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "queued_behind_active",
    });

    releaseCleanup();
    const cleanupRes = await cleanupPromise;
    expect(cleanupRes.statusCode).toBe(200);
    expect(cleanupRes.json().status).toBe("completed");

    // Back-to-back scheduled call inside 60s STILL returns 429 with Retry-After!
    clock += 5_000;
    const cooldownRes = await app.inject({
      method: "POST",
      url: "/internal/worker/dispatch",
      headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
      payload: { mode: "batch" },
    });
    expect(cooldownRes.statusCode).toBe(429);
    expect(Number(cooldownRes.headers["retry-after"])).toBeGreaterThan(0);

    // Queued immediate wake-up executes once the unfulfilled reservation expires cleanly.
    await waitFor(
      () => controller.getStats().bySource.immediate.runs === 2 && !controller.getStats().running,
      1_500,
    );

    // Ops metrics enforce independent OPS_METRICS_SECRET and expose accurate aggregate counters.
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/internal/ops/metrics",
          headers: { authorization: `Bearer ${DISPATCH_SECRET}` },
        })
      ).statusCode,
    ).toBe(401);

    const metricsRes = await app.inject({
      method: "GET",
      url: "/internal/ops/metrics",
      headers: { authorization: `Bearer ${METRICS_SECRET}` },
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.headers["cache-control"]).toBe("no-store");
    const body = metricsRes.json();
    expect(body.workerDispatch.bySource.scheduled.runs).toBe(1);
    expect(body.workerDispatch.bySource.scheduled.rejectedOverlap).toBe(1);
    expect(body.workerDispatch.bySource.scheduled.rejectedCooldown).toBe(1);
    expect(body.workerDispatch.bySource.immediate.runs).toBe(2);
    expect(body.workerDispatch.cleanup.totalRuns).toBe(1);
    expect(body.workerDispatch.cleanup.totalSucceeded).toBe(1);
    expect(body.workerDispatch.avgDurationMs).toBe(30);
    expect(body.workerDispatch.maxDurationMs).toBe(30);
    expect(JSON.stringify(body)).not.toContain(DISPATCH_SECRET);
    expect(JSON.stringify(body)).not.toContain(METRICS_SECRET);
  });

  it("cancels pending immediate timer cleanly on shutdown and refuses subsequent wake-ups", async () => {
    const runWorkerFn = vi.fn(async (): Promise<WorkerDispatchOutcome> => {
      return { exitCode: 0, durationMs: 10, timedOut: false };
    });

    const app = Fastify({ logger: false });
    const controller = registerWorkerDispatchRoutes(app, {
      config: loadApiConfig({
        NODE_ENV: "test",
        WORKER_DISPATCH_ENABLED: "true",
        WORKER_DISPATCH_SECRET: DISPATCH_SECRET,
        WORKER_IMMEDIATE_COALESCE_MS: "500",
      }),
      metrics: createApiMetricsCollector(),
      runWorkerFn,
    });

    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: true,
      status: "scheduled",
    });
    await app.close();
    expect(controller.requestImmediateWakeup("resource_created")).toEqual({
      accepted: false,
      reason: "closed",
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(runWorkerFn).not.toHaveBeenCalled();
  });

  it("reads Linux cgroup v2 and v1 memory snapshots safely and reports unavailable when missing", () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "s19-cgroup-"));
    try {
      // Missing -> unavailable (never invents values).
      expect(readContainerMemorySnapshot(path.join(tmpBase, "missing"))).toEqual({
        available: false,
        version: null,
        currentMb: null,
        limitMb: null,
        peakMb: null,
      });

      // cgroup v2 with finite limit and peak.
      const v2Dir = path.join(tmpBase, "v2");
      fs.mkdirSync(v2Dir);
      fs.writeFileSync(path.join(v2Dir, "memory.current"), String(180 * 1024 * 1024));
      fs.writeFileSync(path.join(v2Dir, "memory.max"), String(512 * 1024 * 1024));
      fs.writeFileSync(path.join(v2Dir, "memory.peak"), String(245 * 1024 * 1024));
      expect(readContainerMemorySnapshot(v2Dir)).toEqual({
        available: true,
        version: "v2",
        currentMb: 180,
        limitMb: 512,
        peakMb: 245,
      });

      // cgroup v2 with "max" limit -> limitMb null.
      fs.writeFileSync(path.join(v2Dir, "memory.max"), "max\n");
      expect(readContainerMemorySnapshot(v2Dir).limitMb).toBeNull();

      // cgroup v1 with kernel huge sentinel limit -> limitMb null.
      const v1Dir = path.join(tmpBase, "v1");
      fs.mkdirSync(path.join(v1Dir, "memory"), { recursive: true });
      fs.writeFileSync(
        path.join(v1Dir, "memory", "memory.usage_in_bytes"),
        String(120 * 1024 * 1024),
      );
      fs.writeFileSync(
        path.join(v1Dir, "memory", "memory.limit_in_bytes"),
        "9223372036854771712\n",
      );
      fs.writeFileSync(
        path.join(v1Dir, "memory", "memory.max_usage_in_bytes"),
        String(200 * 1024 * 1024),
      );
      expect(readContainerMemorySnapshot(v1Dir)).toEqual({
        available: true,
        version: "v1",
        currentMb: 120,
        limitMb: null,
        peakMb: 200,
      });
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
