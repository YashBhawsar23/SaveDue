import {
  QueueCommitOutcomeUncertainError,
  type ClaimedBackgroundJob,
} from "@saved-resources/database";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "./config.js";
import { runWorkerBatch, runWorkerContinuous, type QueueRepositoryOps } from "./engine.js";
import { createWorkerLogger } from "./logger.js";
import { createJobHandlerRegistry } from "./registry.js";

const fakePool = {} as Pool;

function makeJob(idx: number, jobType = "test.job", attemptCount = 1): ClaimedBackgroundJob {
  const now = new Date();
  return {
    id: `00000000-0000-4000-8000-${String(idx).padStart(12, "0")}`,
    jobType,
    userId: "user-1",
    resourceId: null,
    status: "running",
    runAt: now,
    requestedRunAt: null,
    requestScheduleKind: "immediate",
    createdAt: now,
    updatedAt: now,
    attemptCount,
    maxAttempts: 3,
    leaseToken: `10000000-0000-4000-8000-${String(idx).padStart(12, "0")}`,
    leaseOwner: "test-w",
    leaseExpiresAt: new Date(now.getTime() + 10_000),
    lastAttemptAt: now,
    completedAt: null,
    idempotencyKey: `k-${idx}`,
    lastErrorCode: null,
    payload: {},
  };
}

function makeBaseRepo(
  jobs: ClaimedBackgroundJob[],
  overrides: Partial<QueueRepositoryOps> = {},
): QueueRepositoryOps & {
  claimedCalls: number;
  succeededIds: string[];
  failedCalls: Array<{ id: string; code: string }>;
  renewCalls: number;
} {
  const queue = [...jobs];
  const state = {
    claimedCalls: 0,
    succeededIds: [] as string[],
    failedCalls: [] as Array<{ id: string; code: string }>,
    renewCalls: 0,
  };
  const ops: QueueRepositoryOps = {
    reclaimExpiredLeases: async () => ({ requeued: 0, deadLettered: 0 }),
    claimJobs: async (_p, opts) => {
      state.claimedCalls += 1;
      expect(opts.batchSize).toBe(1);
      const next = queue.shift();
      return next ? [next] : [];
    },
    verifyClaimedJobFenceForStart: async () => ({
      valid: true,
      leaseExpiresAt: new Date(Date.now() + 10_000),
    }),
    renewJobLease: async () => {
      state.renewCalls += 1;
      return true;
    },
    completeJobSucceeded: async (_p, fence) => {
      state.succeededIds.push(fence.jobId);
      return true;
    },
    failJobAttempt: async (_p, input) => {
      state.failedCalls.push({ id: input.jobId, code: input.errorCode });
      return { updated: true, nextStatus: input.permanent ? "dead_letter" : "queued" };
    },
    ...overrides,
  };
  return Object.assign(ops, state);
}

const silentLogger = createWorkerLogger("silent", () => {});

describe("Stage 08-R — FIX-S8R-01 capacity-aware claiming", () => {
  it("claims strictly 1 job at a time when concurrency=1 even with larger batch size", async () => {
    const jobs = [makeJob(1), makeJob(2), makeJob(3)];
    const repo = makeBaseRepo(jobs);
    const seenOrder: string[] = [];
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_CONCURRENCY: "1",
        WORKER_BATCH_SIZE: "3",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
        WORKER_HANDLER_TIMEOUT_MS: "5000",
        WORKER_BATCH_BUDGET_MS: "10000",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async ({ job }) => {
          seenOrder.push(job.id);
        },
      }),
      logger: silentLogger,
      repo,
    });

    expect(summary.claimed).toBe(3);
    expect(summary.succeeded).toBe(3);
    expect(summary.maxOutstandingClaims).toBe(1);
    expect(summary.maxConcurrentHandlers).toBe(1);
    expect(seenOrder).toEqual(jobs.map((j) => j.id));
  });

  it("never exceeds WORKER_BATCH_SIZE when concurrency > remaining batch allowance", async () => {
    const jobs = [makeJob(1), makeJob(2), makeJob(3), makeJob(4)];
    const repo = makeBaseRepo(jobs);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_CONCURRENCY: "4",
        WORKER_BATCH_SIZE: "2",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
        WORKER_HANDLER_TIMEOUT_MS: "5000",
        WORKER_BATCH_BUDGET_MS: "10000",
      }),
      registry: createJobHandlerRegistry({ "test.job": async () => {} }),
      logger: silentLogger,
      repo,
    });

    expect(summary.claimed).toBe(2);
    expect(summary.succeeded).toBe(2);
    expect(summary.maxOutstandingClaims).toBeLessThanOrEqual(2);
  });

  it("skips invoking handler when lease is lost or deleted immediately before start", async () => {
    const repo = makeBaseRepo([makeJob(1)], {
      verifyClaimedJobFenceForStart: async () => ({ valid: false }),
    });
    let invoked = false;
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({ WORKER_MODE: "batch" }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          invoked = true;
        },
      }),
      logger: silentLogger,
      repo,
    });

    expect(invoked).toBe(false);
    expect(summary.skippedStaleBeforeStart).toBe(1);
    expect(summary.succeeded).toBe(0);
    expect(repo.succeededIds).toEqual([]);
  });

  it("does not invoke handler when shutdown or batch deadline fires during in-flight claim", async () => {
    const controller = new AbortController();
    const repoAbort = makeBaseRepo([makeJob(1)], {
      claimJobs: async () => {
        controller.abort();
        return [makeJob(1)];
      },
    });
    let invoked = false;
    const s1 = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({ WORKER_MODE: "batch" }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          invoked = true;
        },
      }),
      logger: silentLogger,
      signal: controller.signal,
      repo: repoAbort,
    });
    expect(invoked).toBe(false);
    expect(s1.abandonedOnShutdown).toBe(1);
    expect(s1.succeeded).toBe(0);

    let clock = 0;
    const repoBudget = makeBaseRepo([makeJob(2)], {
      claimJobs: async () => {
        clock = 20_000;
        return [makeJob(2)];
      },
    });
    const s2 = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_HANDLER_TIMEOUT_MS: "1000",
        WORKER_BATCH_BUDGET_MS: "5000",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          invoked = true;
        },
      }),
      logger: silentLogger,
      nowMs: () => clock,
      repo: repoBudget,
    });
    expect(invoked).toBe(false);
    expect(s2.abandonedOnBudget).toBe(1);
    expect(s2.status).toBe("budget_exhausted");
  });
});

describe("Stage 08-R — FIX-S8R-02 & FIX-S8R-03 timeout, cancellation, and unresolved supervision", () => {
  it("never reports success when a handler resolves normally AFTER timeout", async () => {
    const repo = makeBaseRepo([makeJob(1)]);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_LEASE_DURATION_MS: "5000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
        WORKER_HANDLER_TIMEOUT_MS: "1000",
        WORKER_BATCH_BUDGET_MS: "10000",
        WORKER_SHUTDOWN_GRACE_MS: "1000",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          await new Promise((r) => setTimeout(r, 1150));
          // Intentionally resolve cleanly instead of throwing!
        },
      }),
      logger: silentLogger,
      repo,
    });

    expect(summary.succeeded).toBe(0);
    expect(summary.timedOut).toBe(1);
    expect(summary.retried).toBe(1);
    expect(repo.succeededIds).toEqual([]);
    expect(repo.failedCalls).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", code: "HANDLER_TIMEOUT" },
    ]);
  });

  it("abandons without fake success when handler finishes after shutdown grace expiry", async () => {
    const controller = new AbortController();
    const repo = makeBaseRepo([makeJob(1)]);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_LEASE_DURATION_MS: "6000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1500",
        WORKER_HANDLER_TIMEOUT_MS: "5000",
        WORKER_BATCH_BUDGET_MS: "10000",
        WORKER_SHUTDOWN_GRACE_MS: "500",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          controller.abort();
          await new Promise((r) => setTimeout(r, 600));
        },
      }),
      logger: silentLogger,
      signal: controller.signal,
      repo,
    });

    expect(summary.succeeded).toBe(0);
    expect(summary.abandonedOnShutdown).toBe(1);
    expect(repo.succeededIds).toEqual([]);
    expect(repo.failedCalls).toEqual([]);
  });

  it("marks unresolved_non_cooperative, stops heartbeats, ignores late rejection, and halts continuous mode", async () => {
    let lateReject!: (err: Error) => void;
    let renewCount = 0;
    const repo = makeBaseRepo([makeJob(1)], {
      renewJobLease: async () => {
        renewCount += 1;
        return true;
      },
    });
    const cont = await runWorkerContinuous({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "continuous",
        WORKER_LEASE_DURATION_MS: "6000",
        WORKER_HEARTBEAT_INTERVAL_MS: "1000",
        WORKER_HANDLER_TIMEOUT_MS: "1000",
        WORKER_BATCH_BUDGET_MS: "5000",
        WORKER_SHUTDOWN_GRACE_MS: "500",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () =>
          new Promise<void>((_resolve, reject) => {
            lateReject = reject;
          }),
      }),
      logger: silentLogger,
      repo,
    });

    expect(cont.status).toBe("unresolved_failure");
    expect(cont.hasUnresolvedWork).toBe(true);
    expect(cont.batchesRun).toBe(1);
    expect(cont.totalUnresolvedNonCooperative).toBe(1);
    expect(repo.succeededIds).toEqual([]);
    expect(repo.failedCalls).toEqual([]);

    const renewsAtExit = renewCount;
    // Trigger late rejection AFTER worker gave up — must NOT crash or write DB!
    lateReject(new Error("late boom after abandon"));
    await new Promise((r) => setTimeout(r, 50));
    expect(renewCount).toBe(renewsAtExit);
    expect(repo.succeededIds).toEqual([]);
    expect(repo.failedCalls).toEqual([]);
  });

  it("records BATCH_BUDGET_EXCEEDED when monotonic clock crosses batch deadline before settlement", async () => {
    let clock = 0;
    const repo = makeBaseRepo([makeJob(1)]);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_HANDLER_TIMEOUT_MS: "5000",
        WORKER_BATCH_BUDGET_MS: "5000",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          // Past batchDeadlineMs (5000) yet inside default finalisationAllowanceMs (1000).
          clock = 5100;
        },
      }),
      logger: silentLogger,
      nowMs: () => clock,
      repo,
    });

    expect(summary.succeeded).toBe(0);
    expect(summary.timedOut).toBe(1);
    expect(repo.failedCalls).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", code: "BATCH_BUDGET_EXCEEDED" },
    ]);
  });

  it("dead-letters unregistered job types cleanly without halting the batch as unresolved", async () => {
    const repo = makeBaseRepo([makeJob(1, "test.missing"), makeJob(2, "test.valid")]);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({ WORKER_MODE: "batch", WORKER_CONCURRENCY: "1" }),
      registry: createJobHandlerRegistry({ "test.valid": async () => {} }),
      logger: silentLogger,
      repo,
    });

    expect(summary.status).toBe("completed");
    expect(summary.hasUnresolvedWork).toBe(false);
    expect(summary.deadLettered).toBe(1);
    expect(summary.succeeded).toBe(1);
    expect(repo.failedCalls).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", code: "UNSUPPORTED_JOB_TYPE" },
    ]);
  });
});

describe("Stage 08-R2 — watchdog, fatal batch state, monotonic shutdown, and DB budgets", () => {
  it("FIX-S8R2-01: independent lease watchdog aborts handler even while heartbeat hangs", async () => {
    let releaseHb!: (ok: boolean) => void;
    let observedAborted = false;
    let observedLeaseLost = false;
    const cfg = {
      ...loadWorkerConfig({ WORKER_MODE: "batch" }),
      WORKER_LEASE_DURATION_MS: 80,
      WORKER_HEARTBEAT_INTERVAL_MS: 20,
      WORKER_HANDLER_TIMEOUT_MS: 2000,
      WORKER_BATCH_BUDGET_MS: 3000,
      WORKER_SHUTDOWN_GRACE_MS: 50,
    };
    const repo = makeBaseRepo([makeJob(1)], {
      renewJobLease: async () =>
        new Promise<boolean>((resolve) => {
          releaseHb = resolve;
        }),
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: cfg,
      registry: createJobHandlerRegistry({
        "test.job": async ({ signal, isLeaseLost }) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1000);
            signal.addEventListener("abort", () => {
              observedAborted = true;
              observedLeaseLost = isLeaseLost();
              clearTimeout(t);
              resolve();
            });
          });
        },
      }),
      logger: silentLogger,
      repo,
    });
    // Resolve delayed heartbeat AFTER lease expiry — must NOT resurrect ownership or succeed!
    releaseHb?.(true);
    expect(observedAborted).toBe(true);
    expect(observedLeaseLost).toBe(true);
    expect(summary.succeeded).toBe(0);
    expect(summary.leaseLost).toBe(1);
    expect(repo.succeededIds).toEqual([]);
  });

  it("FIX-S8R2-01: successful timely heartbeat reschedules watchdog and clears timers on exit", async () => {
    let renewCount = 0;
    const cfg = {
      ...loadWorkerConfig({ WORKER_MODE: "batch" }),
      WORKER_LEASE_DURATION_MS: 200,
      WORKER_HEARTBEAT_INTERVAL_MS: 40,
      WORKER_HANDLER_TIMEOUT_MS: 1000,
      WORKER_BATCH_BUDGET_MS: 2000,
      WORKER_SHUTDOWN_GRACE_MS: 50,
    };
    const repo = makeBaseRepo([makeJob(1)], {
      renewJobLease: async () => {
        renewCount += 1;
        // First renewal fails with a transient DB/network error; second succeeds and extends lease past 200ms!
        if (renewCount === 1) {
          throw new Error("transient_heartbeat_blip");
        }
        return true;
      },
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: cfg,
      registry: createJobHandlerRegistry({
        "test.job": async ({ signal, isLeaseLost }) => {
          await new Promise((r) => setTimeout(r, 230));
          expect(signal.aborted).toBe(false);
          expect(isLeaseLost()).toBe(false);
        },
      }),
      logger: silentLogger,
      repo,
    });
    expect(summary.succeeded).toBe(1);
    expect(renewCount).toBeGreaterThanOrEqual(2);
    const afterDone = renewCount;
    await new Promise((r) => setTimeout(r, 80));
    expect(renewCount).toBe(afterDone);
  });

  it("FIX-S8R2-02: prevents pending claim and pending pre-start check from starting after fatal unresolved state", async () => {
    const started: string[] = [];
    let releaseClaimB!: () => void;
    let releasePreStartB!: () => void;
    let claimCount = 0;
    let neverReject!: (e: Error) => void;
    const cfg = {
      ...loadWorkerConfig({ WORKER_MODE: "batch" }),
      WORKER_CONCURRENCY: 3,
      WORKER_BATCH_SIZE: 3,
      WORKER_LEASE_DURATION_MS: 5000,
      WORKER_HEARTBEAT_INTERVAL_MS: 1000,
      WORKER_HANDLER_TIMEOUT_MS: 60,
      WORKER_BATCH_BUDGET_MS: 5000,
      WORKER_SHUTDOWN_GRACE_MS: 40,
    };
    const repo = makeBaseRepo([makeJob(1, "t.stuck"), makeJob(2, "t.b"), makeJob(3, "t.c")], {
      claimJobs: async () => {
        claimCount += 1;
        if (claimCount === 1) return [makeJob(1, "t.stuck")];
        if (claimCount === 2) {
          return new Promise((r) => {
            releaseClaimB = () => r([makeJob(2, "t.b")]);
          });
        }
        return [makeJob(3, "t.c")];
      },
      verifyClaimedJobFenceForStart: async (_p, fence) => {
        if (fence.jobId.endsWith("003")) {
          return new Promise((r) => {
            releasePreStartB = () =>
              r({ valid: true, leaseExpiresAt: new Date(Date.now() + 5000) });
          });
        }
        return { valid: true, leaseExpiresAt: new Date(Date.now() + 5000) };
      },
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: cfg,
      registry: createJobHandlerRegistry({
        "t.stuck": async () =>
          new Promise((_, rej) => {
            neverReject = rej;
            setTimeout(() => {
              releaseClaimB?.();
              releasePreStartB?.();
            }, 300);
          }),
        "t.b": async () => {
          started.push("t.b");
        },
        "t.c": async () => {
          started.push("t.c");
        },
      }),
      logger: silentLogger,
      repo,
    });
    neverReject?.(new Error("late"));
    expect(started).toEqual([]);
    expect(summary.status).toBe("unresolved_non_cooperative");
    expect(summary.hasUnresolvedWork).toBe(true);
    expect(summary.unresolvedNonCooperative).toBe(1);
    expect(summary.succeeded).toBe(0);
  });

  it("FIX-S8R2-02: ordinary empty claim in one slot does not cancel another active slot", async () => {
    let claimCount = 0;
    const repo = makeBaseRepo([makeJob(1)], {
      claimJobs: async () => {
        claimCount += 1;
        return claimCount === 1 ? [makeJob(1)] : [];
      },
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: loadWorkerConfig({
        WORKER_MODE: "batch",
        WORKER_CONCURRENCY: "2",
        WORKER_BATCH_SIZE: "4",
      }),
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          await new Promise((r) => setTimeout(r, 40));
        },
      }),
      logger: silentLogger,
      repo,
    });
    expect(summary.status).toBe("completed");
    expect(summary.succeeded).toBe(1);
    expect(summary.hasUnresolvedWork).toBe(false);
  });

  it("FIX-S8R2-03: rejects success when handler settles after monotonic shutdown grace deadline before timer fires", async () => {
    let clock = 0;
    const controller = new AbortController();
    const repo = makeBaseRepo([makeJob(1)]);
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "batch" }),
        WORKER_CONCURRENCY: 1,
        WORKER_BATCH_SIZE: 1,
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 1000,
        WORKER_HANDLER_TIMEOUT_MS: 5000,
        WORKER_BATCH_BUDGET_MS: 10_000,
        WORKER_SHUTDOWN_GRACE_MS: 50,
      },
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          controller.abort();
          // Repeated abort events cannot extend the captured shutdown deadline.
          clock = 100;
        },
      }),
      logger: silentLogger,
      signal: controller.signal,
      nowMs: () => clock,
      repo,
    });
    expect(summary.succeeded).toBe(0);
    expect(summary.abandonedOnShutdown).toBe(1);
    expect(repo.succeededIds).toEqual([]);
  });

  it("FIX-S8R2-04: bounds terminal mutation timeout to remaining finalisation budget and handles uncertain commit errors safely", async () => {
    let observedTimeoutMs = 0;
    let clock = 0;
    const repo = makeBaseRepo([makeJob(1)], {
      completeJobSucceeded: async (_p, fence) => {
        observedTimeoutMs = fence.timeoutMs ?? 0;
        throw new Error("network_drop_after_commit_sent");
      },
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "batch" }),
        WORKER_LEASE_DURATION_MS: 60_000,
        WORKER_HEARTBEAT_INTERVAL_MS: 20_000,
        WORKER_HANDLER_TIMEOUT_MS: 100,
        WORKER_BATCH_BUDGET_MS: 100,
        WORKER_SHUTDOWN_GRACE_MS: 50,
      },
      finalisationAllowanceMs: 120,
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          clock = 50; // 50ms left in batch + 120ms finalisation = 170ms (much less than 60s lease!)
        },
      }),
      logger: silentLogger,
      nowMs: () => clock,
      repo,
    });
    expect(observedTimeoutMs).toBeGreaterThan(0);
    expect(observedTimeoutMs).toBeLessThanOrEqual(200);
    expect(summary.succeeded).toBe(0);
    expect(summary.leaseLost).toBe(1);
    // Uncertain commit MUST NOT trigger an unfenced duplicate failure mutation!
    expect(repo.failedCalls).toEqual([]);
  });

  it("FIX-S8R2-04: handles delayed heartbeat crossing shutdown grace deadline and skips success mutation", async () => {
    let clock = 0;
    const controller = new AbortController();
    let releaseHb!: (ok: boolean) => void;
    const cfg = {
      ...loadWorkerConfig({ WORKER_MODE: "batch" }),
      WORKER_LEASE_DURATION_MS: 5000,
      WORKER_HEARTBEAT_INTERVAL_MS: 1000,
      WORKER_HANDLER_TIMEOUT_MS: 5000,
      WORKER_BATCH_BUDGET_MS: 10_000,
      WORKER_SHUTDOWN_GRACE_MS: 80,
    };
    const repo = makeBaseRepo([makeJob(1)], {
      renewJobLease: async () =>
        new Promise<boolean>((resolve) => {
          releaseHb = resolve;
        }),
    });
    const summary = await runWorkerBatch({
      pool: fakePool,
      config: cfg,
      finalisationAllowanceMs: 50,
      registry: createJobHandlerRegistry({
        "test.job": async ({ renewLeaseNow }) => {
          // Kick off a slow heartbeat RPC, trigger shutdown, then settle after grace deadline.
          void renewLeaseNow();
          controller.abort();
          clock = 100; // past shutdownDeadline (0 + 80 = 80)!
        },
      }),
      logger: silentLogger,
      signal: controller.signal,
      nowMs: () => clock,
      repo,
    });
    releaseHb?.(true);
    expect(summary.succeeded).toBe(0);
    expect(summary.abandonedOnShutdown).toBe(1);
    expect(repo.succeededIds).toEqual([]);
  });

  it("FIX-S8R3-01: does not inflate <250ms remaining DB timeouts and enforces elapsed finalisation deadline", async () => {
    let observedTimeoutMs = 0;
    const repo = makeBaseRepo([makeJob(1)], {
      completeJobSucceeded: async (_p, fence) => {
        observedTimeoutMs = fence.timeoutMs ?? 0;
        // Simulates a DB call that ignores server timeout and takes 120ms against a 70ms total budget.
        await new Promise((r) => setTimeout(r, 120));
        return true;
      },
    });
    const startedAt = performance.now();
    const cont = await runWorkerContinuous({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "continuous" }),
        WORKER_CONCURRENCY: 1,
        WORKER_BATCH_SIZE: 1,
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 2000,
        WORKER_HANDLER_TIMEOUT_MS: 50,
        WORKER_BATCH_BUDGET_MS: 50,
        WORKER_SHUTDOWN_GRACE_MS: 20,
      },
      finalisationAllowanceMs: 20,
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          // Finish quickly inside batch budget so terminal write runs with ~70ms remaining.
        },
      }),
      logger: silentLogger,
      repo,
    });
    const elapsedMs = performance.now() - startedAt;

    expect(observedTimeoutMs).toBeGreaterThan(0);
    expect(observedTimeoutMs).toBeLessThanOrEqual(75);
    expect(elapsedMs).toBeLessThan(115);
    expect(cont.status).toBe("unresolved_failure");
    expect(cont.hasUnresolvedWork).toBe(true);
    expect(cont.batchesRun).toBe(1);
    expect(cont.totalSucceeded).toBe(0);
    expect(repo.failedCalls).toEqual([]);
  });

  it("FIX-S8R3-01: halts continuous mode without starting handlers when claimJobs or pre-start hangs past budget", async () => {
    let invoked = false;
    const repoSlowClaim = makeBaseRepo([makeJob(1)], {
      claimJobs: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return [makeJob(1)];
      },
    });
    const t1 = performance.now();
    const sClaim = await runWorkerContinuous({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "continuous" }),
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 2000,
        WORKER_HANDLER_TIMEOUT_MS: 50,
        WORKER_BATCH_BUDGET_MS: 50,
        WORKER_SHUTDOWN_GRACE_MS: 20,
      },
      finalisationAllowanceMs: 20,
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          invoked = true;
        },
      }),
      logger: silentLogger,
      repo: repoSlowClaim,
    });
    expect(performance.now() - t1).toBeLessThan(120);
    expect(invoked).toBe(false);
    expect(sClaim.status).toBe("unresolved_failure");
    expect(sClaim.hasUnresolvedWork).toBe(true);

    const repoSlowPreStart = makeBaseRepo([makeJob(2)], {
      verifyClaimedJobFenceForStart: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return { valid: true, leaseExpiresAt: new Date(Date.now() + 5000) };
      },
    });
    const t2 = performance.now();
    const sPreStart = await runWorkerContinuous({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "continuous" }),
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 2000,
        WORKER_HANDLER_TIMEOUT_MS: 50,
        WORKER_BATCH_BUDGET_MS: 50,
        WORKER_SHUTDOWN_GRACE_MS: 20,
      },
      finalisationAllowanceMs: 20,
      registry: createJobHandlerRegistry({
        "test.job": async () => {
          invoked = true;
        },
      }),
      logger: silentLogger,
      repo: repoSlowPreStart,
    });
    expect(performance.now() - t2).toBeLessThan(120);
    expect(invoked).toBe(false);
    expect(sPreStart.status).toBe("unresolved_failure");
    expect(sPreStart.hasUnresolvedWork).toBe(true);
  });

  it("FIX-S8R3-01: preserves truthful success on late commit ACK and avoids unfenced retry on QueueCommitOutcomeUncertainError", async () => {
    let clock = 0;
    const repoLateAck = makeBaseRepo([makeJob(1)], {
      completeJobSucceeded: async (_p, fence) => {
        // Server committed; ACK arrives slightly after deadline while inside wait.
        clock = (fence.deadlineMs ?? 0) + 10;
        return true;
      },
    });
    const sLate = await runWorkerBatch({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "batch" }),
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 2000,
        WORKER_HANDLER_TIMEOUT_MS: 50,
        WORKER_BATCH_BUDGET_MS: 50,
        WORKER_SHUTDOWN_GRACE_MS: 20,
      },
      finalisationAllowanceMs: 30,
      nowMs: () => clock,
      registry: createJobHandlerRegistry({ "test.job": async () => {} }),
      logger: silentLogger,
      repo: repoLateAck,
    });
    expect(sLate.succeeded).toBe(1);
    expect(sLate.leaseLost).toBe(0);

    const events: Array<{ event?: string; uncertainCommit?: boolean }> = [];
    const capturingLogger = createWorkerLogger("info", (line) => {
      events.push(JSON.parse(line) as { event?: string; uncertainCommit?: boolean });
    });
    const repoUncertain = makeBaseRepo([makeJob(2)], {
      completeJobSucceeded: async () => {
        throw new QueueCommitOutcomeUncertainError("socket drop during COMMIT");
      },
    });
    const sUncertain = await runWorkerBatch({
      pool: fakePool,
      config: {
        ...loadWorkerConfig({ WORKER_MODE: "batch" }),
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 2000,
        WORKER_HANDLER_TIMEOUT_MS: 50,
        WORKER_BATCH_BUDGET_MS: 50,
        WORKER_SHUTDOWN_GRACE_MS: 20,
      },
      finalisationAllowanceMs: 30,
      registry: createJobHandlerRegistry({ "test.job": async () => {} }),
      logger: capturingLogger,
      repo: repoUncertain,
    });
    expect(sUncertain.succeeded).toBe(0);
    expect(sUncertain.leaseLost).toBe(1);
    expect(repoUncertain.failedCalls).toEqual([]);
    expect(
      events.some((e) => e.event === "worker.complete_uncertain" && e.uncertainCommit === true),
    ).toBe(true);
  });

  it("FIX-S8R3-02: real child-process supervisor runs current TS source (no dist/) and emits structured unresolved exit evidence", async () => {
    const { spawn } = await import("node:child_process");
    const path = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const workerSrcDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")),
    );
    const configUrl = pathToFileURL(path.join(workerSrcDir, "config.ts")).href;
    const supervisorUrl = pathToFileURL(path.join(workerSrcDir, "supervisor.ts")).href;
    const loggerUrl = pathToFileURL(path.join(workerSrcDir, "logger.ts")).href;
    const registryUrl = pathToFileURL(path.join(workerSrcDir, "registry.ts")).href;

    const childCode = `
      import { loadWorkerConfig } from ${JSON.stringify(configUrl)};
      import { superviseWorkerRun } from ${JSON.stringify(supervisorUrl)};
      import { createWorkerLogger } from ${JSON.stringify(loggerUrl)};
      import { createJobHandlerRegistry } from ${JSON.stringify(registryUrl)};
      const now = new Date();
      let claimed = false;
      const logger = createWorkerLogger("info");
      const cfg = {
        ...loadWorkerConfig({ WORKER_MODE: "continuous" }),
        WORKER_LEASE_DURATION_MS: 5000,
        WORKER_HEARTBEAT_INTERVAL_MS: 1000,
        WORKER_HANDLER_TIMEOUT_MS: 60,
        WORKER_BATCH_BUDGET_MS: 1000,
        WORKER_SHUTDOWN_GRACE_MS: 40,
      };
      const repo = {
        reclaimExpiredLeases: async () => ({ requeued: 0, deadLettered: 0 }),
        claimJobs: async () => claimed ? [] : (claimed = true, [{
          id: "00000000-0000-4000-8000-000000000001",
          jobType: "test.stuck",
          userId: "u1",
          resourceId: null,
          status: "running",
          runAt: now,
          requestedRunAt: null,
          requestScheduleKind: "immediate",
          createdAt: now,
          updatedAt: now,
          attemptCount: 1,
          maxAttempts: 3,
          leaseToken: "10000000-0000-4000-8000-000000000001",
          leaseOwner: "child-w",
          leaseExpiresAt: new Date(now.getTime() + 5000),
          lastAttemptAt: now,
          completedAt: null,
          idempotencyKey: "k-1",
          lastErrorCode: null,
          payload: {},
        }]),
        verifyClaimedJobFenceForStart: async () => ({ valid: true, leaseExpiresAt: new Date(now.getTime() + 5000) }),
        renewJobLease: async () => true,
        completeJobSucceeded: async () => true,
        failJobAttempt: async () => ({ updated: true, nextStatus: "queued" }),
      };
      await superviseWorkerRun({
        pool: {},
        config: cfg,
        registry: createJobHandlerRegistry({
          "test.stuck": () => {
            logger.warn("test.handler_started", { jobType: "test.stuck" });
            return new Promise(() => {});
          },
        }),
        logger,
        repo,
      });
    `;

    const result = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    }>((resolve) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", childCode],
        {
          cwd: path.resolve(workerSrcDir, "..", "..", ".."),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, 8000);
      child.stdout.on("data", (d: Buffer) => stdoutChunks.push(d));
      child.stderr.on("data", (d: Buffer) => stderrChunks.push(d));
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve({
          code,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          timedOut,
        });
      });
    });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    const combinedLines = [...result.stdout.split(/\r?\n/), ...result.stderr.split(/\r?\n/)]
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    // Reject import, syntax, module resolution, or startup failures outright.
    expect(result.stderr).not.toMatch(
      /ERR_MODULE_NOT_FOUND|SyntaxError|ReferenceError|TypeError|Cannot find/i,
    );
    const parsedEvents = combinedLines
      .map((line) => {
        try {
          return JSON.parse(line) as { event?: string };
        } catch {
          return null;
        }
      })
      .filter((e): e is { event?: string } => e !== null)
      .map((e) => e.event);

    expect(parsedEvents).toContain("worker.supervisor_started");
    expect(parsedEvents).toContain("test.handler_started");
    expect(parsedEvents).toContain("worker.unresolved_execution");
    expect(parsedEvents).toContain("worker.unresolved_execution_exit");
  }, 15_000);
});
