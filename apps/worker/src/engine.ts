import { performance } from "node:perf_hooks";
import {
  claimJobs,
  completeJobSucceeded,
  failJobAttempt,
  QueueCommitOutcomeUncertainError,
  QueueOperationDeadlineError,
  reclaimExpiredLeases,
  renewJobLease,
  verifyClaimedJobFenceForStart,
  type ClaimedBackgroundJob,
} from "@saved-resources/database";
import { computeRetryDelayMs } from "@saved-resources/shared";
import { toSafeErrorMeta } from "@saved-resources/shared/logging";
import type { Pool } from "pg";
import type { WorkerConfig } from "./config.js";
import { classifyJobError, PermanentJobError } from "./errors.js";
import type { WorkerLogger } from "./logger.js";
import type { JobHandlerRegistry } from "./registry.js";

export type JobExecutionOutcome =
  | "succeeded"
  | "retried"
  | "dead_letter"
  | "lease_lost"
  | "timed_out_retried"
  | "timed_out_dead_letter"
  | "budget_expired_abandoned"
  | "shutdown_abandoned"
  | "unresolved_non_cooperative"
  | "skipped_stale_before_start"
  | "fatal_aborted_before_start";

export interface WorkerBatchSummary {
  status:
    | "completed"
    | "aborted"
    | "budget_exhausted"
    | "shutdown_grace_exceeded"
    | "unresolved_non_cooperative";
  claimed: number;
  succeeded: number;
  retried: number;
  deadLettered: number;
  timedOut: number;
  leaseLost: number;
  skippedStaleBeforeStart: number;
  reclaimedExpired: number;
  reclaimedDeadLettered: number;
  abandonedOnBudget: number;
  abandonedOnShutdown: number;
  unresolvedNonCooperative: number;
  hasUnresolvedWork: boolean;
  /** True when the batch stopped claiming due to batchSize cap or remaining time budget (not an empty queue). */
  drainIncomplete?: boolean;
  maxConcurrentHandlers: number;
  maxOutstandingClaims: number;
  durationMs: number;
}

export interface QueueRepositoryOps {
  reclaimExpiredLeases: typeof reclaimExpiredLeases;
  claimJobs: typeof claimJobs;
  verifyClaimedJobFenceForStart: typeof verifyClaimedJobFenceForStart;
  renewJobLease: typeof renewJobLease;
  completeJobSucceeded: typeof completeJobSucceeded;
  failJobAttempt: typeof failJobAttempt;
}

const DEFAULT_REPO_OPS: QueueRepositoryOps = {
  reclaimExpiredLeases,
  claimJobs,
  verifyClaimedJobFenceForStart,
  renewJobLease,
  completeJobSucceeded,
  failJobAttempt,
};

export interface RunWorkerEngineOptions {
  pool: Pool;
  config: WorkerConfig;
  registry: JobHandlerRegistry;
  logger: WorkerLogger;
  signal?: AbortSignal;
  /** Monotonic clock source (defaults to `performance.now`). */
  nowMs?: () => number;
  /** Optional deterministic RNG for retry jitter tests. */
  randomUnit?: () => number;
  /** Optional sleep helper for deterministic polling/backoff unit tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Optional repository seam for deterministic unit/lifecycle testing. */
  repo?: Partial<QueueRepositoryOps>;
  /**
   * Optional bounded finalisation allowance (ms) after normal execution budget
   * or shutdown grace to issue short fenced terminal writes and await cleanup.
   * Defaults to `min(1000, WORKER_SHUTDOWN_GRACE_MS)`.
   */
  finalisationAllowanceMs?: number;
}

/**
 * Interruptible delay that resolves early and removes listeners on abort.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Computes an absolute monotonic deadline capped by `capMs` without inflating
 * small remaining budgets upward (FIX-S8R3-01).
 */
function computeDeadlineMs(
  now: number,
  absoluteCapMs: number,
  capMs = 5000,
): { deadlineMs: number; timeoutMs: number } {
  const remaining = Math.floor(Math.min(absoluteCapMs - now, capMs));
  return { deadlineMs: now + remaining, timeoutMs: remaining };
}

class DbOperationWaitTimeoutError extends Error {
  readonly code = "DB_OPERATION_WAIT_TIMEOUT";
  constructor(operation: string) {
    super(`Queue database operation "${operation}" exceeded its monotonic deadline.`);
    this.name = "DbOperationWaitTimeoutError";
  }
}

/**
 * Bounds waiting on a queue database operation strictly by its absolute monotonic
 * `deadlineMs` (FIX-S8R3-01). Late settlements are ignored cleanly without
 * unhandled rejections. Callers MUST treat timeout as unresolved work and halt
 * claiming / enter fatal supervision rather than continuing silently.
 */
async function awaitDbWithinDeadline<T>(
  operation: string,
  deadlineMs: number,
  nowMs: () => number,
  run: () => Promise<T>,
): Promise<T> {
  const remaining = Math.floor(deadlineMs - nowMs());
  if (remaining <= 0) {
    throw new DbOperationWaitTimeoutError(operation);
  }
  const opPromise = Promise.resolve().then(run);
  // Prevent late rejections from crashing the process after timeout abandonment.
  opPromise.catch(() => {});

  let timer: NodeJS.Timeout | undefined;
  let abandoned = false;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        abandoned = true;
        reject(new DbOperationWaitTimeoutError(operation));
      }, remaining);

      opPromise.then(
        (value) => {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (!abandoned) resolve(value);
        },
        (err) => {
          if (timer) {
            clearTimeout(timer);
            timer = undefined;
          }
          if (!abandoned) reject(err);
        },
      );
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  }
}

/**
 * Awaits a background promise up to `maxWaitMs`, clearing its timer cleanly.
 * Never rejects and never leaves dangling timers behind.
 */
async function awaitBounded(promise: Promise<unknown>, maxWaitMs: number): Promise<boolean> {
  const waitMs = Math.max(0, Math.floor(maxWaitMs));
  if (waitMs === 0) {
    return false;
  }
  let settled = false;
  const wrapped = promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      wrapped,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return settled;
}

interface BatchControl {
  /** Ordinary stop: queue emptied or batch allowance exhausted. Does NOT cancel active jobs. */
  noMoreClaims: boolean;
  /** Fatal stop: an unrecoverable unresolved non-cooperative handler occurred. Cancels all slots. */
  fatalUnresolved: boolean;
  readonly fatalSignal: AbortSignal;
  triggerFatal(reason: string): void;
  /** Absolute monotonic shutdown grace deadline anchored to the FIRST shutdown signal. */
  getShutdownDeadlineMs(): number | undefined;
  isShutdownRequested(): boolean;
  isShutdownGraceExpired(): boolean;
}

async function executeClaimedJob(
  pool: Pool,
  job: ClaimedBackgroundJob,
  claimStartedAtMs: number,
  batchDeadlineMs: number,
  finalisationAllowanceMs: number,
  batchControl: BatchControl,
  config: WorkerConfig,
  registry: JobHandlerRegistry,
  logger: WorkerLogger,
  shutdownSignal: AbortSignal | undefined,
  nowMs: () => number,
  randomUnit: (() => number) | undefined,
  repo: QueueRepositoryOps,
): Promise<{ outcome: JobExecutionOutcome }> {
  const jobController = new AbortController();
  const fence = {
    jobId: job.id,
    leaseToken: job.leaseToken,
    workerId: config.WORKER_ID,
  };

  let leaseLost = false;
  let stopHeartbeats = false;
  let timedOut = false;
  let batchExpired = false;
  let shutdownGraceExpired = false;
  let fatalCancelled = false;
  let unresolved = false;
  let finished = false;
  let outcomeRecorded = false;

  // Conservative monotonic lease tracking anchored BEFORE claim RPC started.
  let localLeaseDeadlineMs = claimStartedAtMs + config.WORKER_LEASE_DURATION_MS;
  let heartbeatTimer: NodeJS.Timeout | undefined;
  let leaseWatchdogTimer: NodeJS.Timeout | undefined;
  let heartbeatInFlight: Promise<boolean> | null = null;
  let deadlineTimer: NodeJS.Timeout | undefined;
  let shutdownGraceTimer: NodeJS.Timeout | undefined;

  const decideOnce = (outcome: JobExecutionOutcome): { outcome: JobExecutionOutcome } => {
    if (outcomeRecorded) {
      return { outcome: "unresolved_non_cooperative" };
    }
    outcomeRecorded = true;
    return { outcome };
  };

  const clearTimer = (t: NodeJS.Timeout | undefined): undefined => {
    if (t) clearTimeout(t);
    return undefined;
  };

  const clearAllTimers = () => {
    heartbeatTimer = clearTimer(heartbeatTimer);
    leaseWatchdogTimer = clearTimer(leaseWatchdogTimer);
    deadlineTimer = clearTimer(deadlineTimer);
    shutdownGraceTimer = clearTimer(shutdownGraceTimer);
  };

  const markLeaseLost = (reason: string) => {
    if (leaseLost) return;
    leaseLost = true;
    stopHeartbeats = true;
    heartbeatTimer = clearTimer(heartbeatTimer);
    leaseWatchdogTimer = clearTimer(leaseWatchdogTimer);
    logger.warn("worker.lease_lost", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
      reason,
    });
    if (!jobController.signal.aborted) {
      const err = new Error(`lease_lost:${reason}`);
      err.name = "AbortError";
      jobController.abort(err);
    }
  };

  // FIX-S8R2-01: Independent monotonic lease-expiry watchdog.
  // Remains active even while heartbeat RPCs hang unresolved, aborting the
  // handler promptly when confirmed local lease validity expires.
  const scheduleLeaseWatchdog = () => {
    leaseWatchdogTimer = clearTimer(leaseWatchdogTimer);
    if (finished || leaseLost || stopHeartbeats || unresolved) return;
    const remaining = Math.floor(localLeaseDeadlineMs - nowMs());
    if (remaining <= 0) {
      markLeaseLost("local_lease_watchdog_expired");
      return;
    }
    leaseWatchdogTimer = setTimeout(() => {
      leaseWatchdogTimer = undefined;
      if (finished || leaseLost || stopHeartbeats || unresolved) return;
      if (nowMs() >= localLeaseDeadlineMs) {
        markLeaseLost("local_lease_watchdog_expired");
      } else {
        // Guard against timers firing slightly early.
        scheduleLeaseWatchdog();
      }
    }, remaining);
  };

  const performRenew = async (): Promise<boolean> => {
    if (leaseLost || stopHeartbeats || finished || unresolved || batchControl.fatalUnresolved) {
      return false;
    }
    if (nowMs() >= localLeaseDeadlineMs) {
      markLeaseLost("local_lease_deadline_passed");
      return false;
    }
    if (batchControl.isShutdownGraceExpired()) {
      stopHeartbeats = true;
      return false;
    }
    if (heartbeatInFlight) return heartbeatInFlight;

    const renewStartedAt = nowMs();
    const renewCap = Math.min(localLeaseDeadlineMs, batchDeadlineMs + finalisationAllowanceMs);
    const { deadlineMs: renewDeadlineMs, timeoutMs: renewTimeoutMs } = computeDeadlineMs(
      renewStartedAt,
      renewCap,
      4000,
    );
    if (renewTimeoutMs <= 0) {
      return false;
    }

    heartbeatInFlight = (async () => {
      try {
        const renewed = await awaitDbWithinDeadline("renewJobLease", renewDeadlineMs, nowMs, () =>
          repo.renewJobLease(pool, {
            ...fence,
            leaseDurationMs: config.WORKER_LEASE_DURATION_MS,
            deadlineMs: renewDeadlineMs,
            timeoutMs: renewTimeoutMs,
            nowMs,
          }),
        );
        if (stopHeartbeats || unresolved || finished || batchControl.fatalUnresolved) {
          return false;
        }
        // Never resurrect expired ownership even if a slow heartbeat resolves true late.
        if (!renewed) {
          markLeaseLost("fence_rejected");
          return false;
        }
        if (nowMs() >= localLeaseDeadlineMs) {
          markLeaseLost("late_heartbeat_after_expiry");
          return false;
        }
        // Anchor new deadline conservatively BEFORE the heartbeat RPC started.
        localLeaseDeadlineMs = renewStartedAt + config.WORKER_LEASE_DURATION_MS;
        scheduleLeaseWatchdog();
        return true;
      } catch (err) {
        logger.warn("worker.heartbeat_error", {
          jobId: job.id,
          jobType: job.jobType,
          ...toSafeErrorMeta(err),
        });
        if (nowMs() >= localLeaseDeadlineMs) {
          markLeaseLost("heartbeat_unreachable_past_lease");
        }
        return false;
      } finally {
        heartbeatInFlight = null;
      }
    })();
    return heartbeatInFlight;
  };

  const scheduleNextHeartbeat = () => {
    heartbeatTimer = clearTimer(heartbeatTimer);
    if (finished || leaseLost || stopHeartbeats || unresolved || batchControl.fatalUnresolved) {
      return;
    }
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = undefined;
      if (finished || leaseLost || stopHeartbeats || unresolved || batchControl.fatalUnresolved) {
        return;
      }
      void performRenew().finally(() => {
        if (
          !finished &&
          !leaseLost &&
          !stopHeartbeats &&
          !unresolved &&
          !batchControl.fatalUnresolved
        ) {
          scheduleNextHeartbeat();
        }
      });
    }, config.WORKER_HEARTBEAT_INTERVAL_MS);
  };

  // --- Authoritative pre-start checks (FIX-S8R-01 + FIX-S8R2-02 + FIX-S8R2-03) ---
  if (batchControl.fatalUnresolved) {
    return decideOnce("fatal_aborted_before_start");
  }
  if (batchControl.isShutdownRequested() || batchControl.isShutdownGraceExpired()) {
    return decideOnce("shutdown_abandoned");
  }
  if (nowMs() >= batchDeadlineMs) {
    return decideOnce("budget_expired_abandoned");
  }
  if (nowMs() >= localLeaseDeadlineMs) {
    return decideOnce("skipped_stale_before_start");
  }

  let preCheckValid: boolean;
  const preStartCap = Math.min(batchDeadlineMs, localLeaseDeadlineMs);
  const { deadlineMs: preStartDeadlineMs, timeoutMs: preStartTimeoutMs } = computeDeadlineMs(
    nowMs(),
    preStartCap,
    3000,
  );
  if (preStartTimeoutMs <= 0) {
    return decideOnce(
      nowMs() >= batchDeadlineMs ? "budget_expired_abandoned" : "skipped_stale_before_start",
    );
  }
  try {
    const check = await awaitDbWithinDeadline(
      "verifyClaimedJobFenceForStart",
      preStartDeadlineMs,
      nowMs,
      () =>
        repo.verifyClaimedJobFenceForStart(pool, fence, {
          deadlineMs: preStartDeadlineMs,
          timeoutMs: preStartTimeoutMs,
          nowMs,
        }),
    );
    preCheckValid = check.valid;
  } catch (err) {
    if (err instanceof DbOperationWaitTimeoutError) {
      batchControl.triggerFatal("db_operation_deadline_exceeded");
      logger.error("worker.prestart_deadline_exceeded", {
        jobId: job.id,
        jobType: job.jobType,
        ...toSafeErrorMeta(err),
      });
      return decideOnce("unresolved_non_cooperative");
    }
    logger.warn("worker.prestart_fence_error", {
      jobId: job.id,
      jobType: job.jobType,
      ...toSafeErrorMeta(err),
    });
    return decideOnce("skipped_stale_before_start");
  }

  if (batchControl.fatalUnresolved) {
    return decideOnce("fatal_aborted_before_start");
  }
  if (!preCheckValid) {
    logger.warn("worker.prestart_stale_lease", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
    });
    return decideOnce("skipped_stale_before_start");
  }
  if (batchControl.isShutdownRequested() || batchControl.isShutdownGraceExpired()) {
    return decideOnce("shutdown_abandoned");
  }
  if (nowMs() >= batchDeadlineMs) {
    return decideOnce("budget_expired_abandoned");
  }
  if (nowMs() >= localLeaseDeadlineMs) {
    return decideOnce("skipped_stale_before_start");
  }

  const jobStartedAtMs = nowMs();
  const handlerDeadlineMs = Math.min(
    jobStartedAtMs + config.WORKER_HANDLER_TIMEOUT_MS,
    batchDeadlineMs,
  );
  const isBatchCapped = batchDeadlineMs <= jobStartedAtMs + config.WORKER_HANDLER_TIMEOUT_MS;

  // FIX-S8R2-03: Arm timer against the absolute monotonic shutdownDeadlineMs.
  const scheduleShutdownGraceTimer = () => {
    shutdownGraceTimer = clearTimer(shutdownGraceTimer);
    if (finished) return;
    const sdDeadline = batchControl.getShutdownDeadlineMs();
    if (sdDeadline === undefined) return;
    const remaining = Math.floor(sdDeadline - nowMs());
    if (remaining <= 0) {
      shutdownGraceExpired = true;
      stopHeartbeats = true;
      if (!jobController.signal.aborted) {
        const abortErr = new Error("shutdown_grace_exceeded");
        abortErr.name = "AbortError";
        jobController.abort(abortErr);
      }
      return;
    }
    shutdownGraceTimer = setTimeout(() => {
      shutdownGraceTimer = undefined;
      if (finished) return;
      if (nowMs() >= sdDeadline) {
        shutdownGraceExpired = true;
        stopHeartbeats = true;
        if (!jobController.signal.aborted) {
          const abortErr = new Error("shutdown_grace_exceeded");
          abortErr.name = "AbortError";
          jobController.abort(abortErr);
        }
      } else {
        scheduleShutdownGraceTimer();
      }
    }, remaining);
  };

  const onShutdown = () => {
    scheduleShutdownGraceTimer();
  };

  const onFatalBatch = () => {
    if (finished) return;
    fatalCancelled = true;
    stopHeartbeats = true;
    heartbeatTimer = clearTimer(heartbeatTimer);
    leaseWatchdogTimer = clearTimer(leaseWatchdogTimer);
    if (!jobController.signal.aborted) {
      const abortErr = new Error("fatal_batch_unresolved");
      abortErr.name = "AbortError";
      jobController.abort(abortErr);
    }
  };

  shutdownSignal?.addEventListener("abort", onShutdown, { once: true });
  batchControl.fatalSignal.addEventListener("abort", onFatalBatch, { once: true });
  if (shutdownSignal?.aborted) {
    onShutdown();
  }
  if (batchControl.fatalSignal.aborted) {
    onFatalBatch();
  }

  // Schedule cooperative abort at min(handlerTimeout, remaining batch budget).
  const scheduleDeadlineTimer = () => {
    deadlineTimer = clearTimer(deadlineTimer);
    if (finished) return;
    const remaining = Math.floor(handlerDeadlineMs - nowMs());
    if (remaining <= 0) {
      if (isBatchCapped || nowMs() >= batchDeadlineMs) batchExpired = true;
      else timedOut = true;
      if (!jobController.signal.aborted) {
        const abortErr = new Error(batchExpired ? "batch_budget_exceeded" : "handler_timeout");
        abortErr.name = "AbortError";
        jobController.abort(abortErr);
      }
      return;
    }
    deadlineTimer = setTimeout(() => {
      deadlineTimer = undefined;
      if (finished) return;
      if (nowMs() >= handlerDeadlineMs) {
        if (isBatchCapped || nowMs() >= batchDeadlineMs) batchExpired = true;
        else timedOut = true;
        if (!jobController.signal.aborted) {
          const abortErr = new Error(batchExpired ? "batch_budget_exceeded" : "handler_timeout");
          abortErr.name = "AbortError";
          jobController.abort(abortErr);
        }
      } else {
        scheduleDeadlineTimer();
      }
    }, remaining);
  };
  scheduleDeadlineTimer();

  // Start independent lease-expiry watchdog AND periodic heartbeats.
  scheduleLeaseWatchdog();
  scheduleNextHeartbeat();

  const handler = registry.get(job.jobType);
  let hadError = false;
  let handlerError: unknown = null;
  let handlerSettled = false;

  try {
    if (!handler) {
      handlerSettled = true;
      throw new PermanentJobError("UNSUPPORTED_JOB_TYPE", "No handler registered for job type.");
    }

    // Final synchronous guard right before invoking handler (FIX-S8R2-02 & FIX-S8R2-03).
    if (batchControl.fatalUnresolved) {
      return decideOnce("fatal_aborted_before_start");
    }
    if (batchControl.isShutdownGraceExpired()) {
      return decideOnce("shutdown_abandoned");
    }
    if (nowMs() >= batchDeadlineMs) {
      return decideOnce("budget_expired_abandoned");
    }
    if (leaseLost || nowMs() >= localLeaseDeadlineMs) {
      return decideOnce("skipped_stale_before_start");
    }

    const workPromise = Promise.resolve().then(() =>
      handler({
        job,
        signal: jobController.signal,
        deadlineMs: handlerDeadlineMs,
        nowMs,
        remainingDeadlineMs: () =>
          Math.max(0, Math.floor(Math.min(handlerDeadlineMs, localLeaseDeadlineMs) - nowMs())),
        isLeaseLost: () => leaseLost || nowMs() >= localLeaseDeadlineMs,
        renewLeaseNow: performRenew,
        assertLeaseHeld: () => {
          if (leaseLost || nowMs() >= localLeaseDeadlineMs) {
            throw new Error("Lease ownership lost.");
          }
        },
      }),
    );

    // Always attach rejection handler so late non-cooperative rejections never crash Node.
    workPromise.catch(() => {});

    // Wait for either handler settlement OR bounded cancellation grace expiry after abort.
    await new Promise<void>((resolve, reject) => {
      let waiterSettled = false;
      let hardWaitTimer: NodeJS.Timeout | undefined;
      let abortCleanup: (() => void) | undefined;

      const finishWait = (err?: unknown, isErr = false) => {
        if (waiterSettled) return;
        waiterSettled = true;
        hardWaitTimer = clearTimer(hardWaitTimer);
        abortCleanup?.();
        if (isErr) reject(err);
        else resolve();
      };

      const startHardWait = () => {
        if (hardWaitTimer || waiterSettled) return;
        const maxGraceMs = Math.max(0, Math.floor(config.WORKER_SHUTDOWN_GRACE_MS));
        hardWaitTimer = setTimeout(() => {
          hardWaitTimer = undefined;
          if (!handlerSettled) {
            unresolved = true;
            stopHeartbeats = true;
            heartbeatTimer = clearTimer(heartbeatTimer);
            leaseWatchdogTimer = clearTimer(leaseWatchdogTimer);
            finishWait();
          }
        }, maxGraceMs + 150);
      };

      const onJobAbort = () => {
        startHardWait();
      };

      if (jobController.signal.aborted) {
        onJobAbort();
      } else {
        jobController.signal.addEventListener("abort", onJobAbort, { once: true });
        abortCleanup = () => jobController.signal.removeEventListener("abort", onJobAbort);
      }

      workPromise.then(
        () => {
          handlerSettled = true;
          if (!unresolved) finishWait();
        },
        (err) => {
          handlerSettled = true;
          if (!unresolved) finishWait(err, true);
        },
      );
    });
  } catch (err) {
    hadError = true;
    handlerError = err;
  } finally {
    finished = true;
    stopHeartbeats = true;
    clearAllTimers();
    shutdownSignal?.removeEventListener("abort", onShutdown);
    batchControl.fatalSignal.removeEventListener("abort", onFatalBatch);
    // FIX-S8R2-04: Bound awaiting pending heartbeat RPC — never stall exit after lease loss/unresolved.
    const pendingHb = heartbeatInFlight as Promise<boolean> | null;
    if (pendingHb && !unresolved && !leaseLost) {
      const sdDeadline = batchControl.getShutdownDeadlineMs();
      const hbWaitCap = Math.min(
        finalisationAllowanceMs,
        Math.max(0, localLeaseDeadlineMs - nowMs()),
        Math.max(0, batchDeadlineMs + finalisationAllowanceMs - nowMs()),
        sdDeadline !== undefined
          ? Math.max(0, sdDeadline + finalisationAllowanceMs - nowMs())
          : finalisationAllowanceMs,
      );
      await awaitBounded(pendingHb, hbWaitCap);
    }
  }

  // --- Authoritative post-handler & post-heartbeat checks (FIX-S8R2-02, -03, -04) ---
  if (unresolved || !handlerSettled) {
    batchControl.triggerFatal("unresolved_non_cooperative");
    logger.error("worker.unresolved_execution", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
      reason: "handler_ignored_cancellation",
    });
    return decideOnce("unresolved_non_cooperative");
  }

  if (fatalCancelled || batchControl.fatalUnresolved) {
    return decideOnce("fatal_aborted_before_start");
  }

  const endedAtMs = nowMs();
  const sdExpiredNow = shutdownGraceExpired || batchControl.isShutdownGraceExpired();
  if (sdExpiredNow) {
    logger.warn("worker.job_abandoned_on_shutdown", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
    });
    return decideOnce("shutdown_abandoned");
  }

  const expiredByDeadline = timedOut || batchExpired || endedAtMs >= handlerDeadlineMs;
  const expiredByBatch = batchExpired || endedAtMs >= batchDeadlineMs;

  if (leaseLost || endedAtMs >= localLeaseDeadlineMs) {
    return decideOnce("lease_lost");
  }

  // Compute remaining bounded terminal DB mutation budget across ALL deadlines (FIX-S8R2-04).
  const sdDeadline = batchControl.getShutdownDeadlineMs();
  const effectiveFinalDeadlineMs = Math.min(
    localLeaseDeadlineMs,
    batchDeadlineMs + finalisationAllowanceMs,
    sdDeadline !== undefined ? sdDeadline + finalisationAllowanceMs : Number.POSITIVE_INFINITY,
  );
  const terminalBudgetMs = Math.floor(effectiveFinalDeadlineMs - nowMs());
  if (terminalBudgetMs <= 0) {
    logger.warn("worker.finalisation_budget_exhausted", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
    });
    return decideOnce(expiredByBatch ? "budget_expired_abandoned" : "lease_lost");
  }

  // Handler finished cleanly BEFORE handler deadline, BEFORE batch deadline,
  // BEFORE shutdown grace expiry, with valid confirmed local lease!
  if (!hadError && !expiredByDeadline) {
    // Re-check shutdown grace & batch deadline synchronously right before DB mutation.
    if (batchControl.isShutdownGraceExpired()) {
      return decideOnce("shutdown_abandoned");
    }
    if (nowMs() >= handlerDeadlineMs || nowMs() >= localLeaseDeadlineMs) {
      return decideOnce("lease_lost");
    }
    const { deadlineMs: completeDeadlineMs, timeoutMs: completeTimeoutMs } = computeDeadlineMs(
      nowMs(),
      effectiveFinalDeadlineMs,
      5000,
    );
    if (completeTimeoutMs <= 0) {
      return decideOnce(expiredByBatch ? "budget_expired_abandoned" : "lease_lost");
    }
    try {
      const ok = await awaitDbWithinDeadline(
        "completeJobSucceeded",
        completeDeadlineMs,
        nowMs,
        () =>
          repo.completeJobSucceeded(pool, {
            ...fence,
            deadlineMs: completeDeadlineMs,
            timeoutMs: completeTimeoutMs,
            nowMs,
          }),
      );
      if (!ok) {
        markLeaseLost("complete_fence_rejected");
        return decideOnce("lease_lost");
      }
      logger.info("worker.job_succeeded", {
        jobId: job.id,
        jobType: job.jobType,
        attempt: job.attemptCount,
      });
      return decideOnce("succeeded");
    } catch (err) {
      if (err instanceof DbOperationWaitTimeoutError) {
        // Underlying DB write may still settle/commit — halt claiming & enter fatal supervision.
        batchControl.triggerFatal("db_operation_deadline_exceeded");
        logger.error("worker.complete_deadline_exceeded", {
          jobId: job.id,
          jobType: job.jobType,
          ...toSafeErrorMeta(err),
        });
        return decideOnce("unresolved_non_cooperative");
      }
      // Commit outcome is genuinely uncertain — NEVER perform an unfenced retry or fake rollback.
      logger.error("worker.complete_uncertain", {
        jobId: job.id,
        jobType: job.jobType,
        uncertainCommit: err instanceof QueueCommitOutcomeUncertainError,
        deadlineExceeded: err instanceof QueueOperationDeadlineError,
        ...toSafeErrorMeta(err),
      });
      return decideOnce("lease_lost");
    }
  }

  // Handler threw OR resolved AFTER deadline (never report fake success!).
  const classified = expiredByDeadline
    ? {
        code: expiredByBatch ? "BATCH_BUDGET_EXCEEDED" : "HANDLER_TIMEOUT",
        permanent: false,
      }
    : classifyJobError(handlerError);

  const retryDelayMs = Math.max(
    computeRetryDelayMs(
      job.attemptCount,
      {
        baseDelayMs: config.WORKER_RETRY_BASE_DELAY_MS,
        maxDelayMs: config.WORKER_RETRY_MAX_DELAY_MS,
        jitterRatio: config.WORKER_RETRY_JITTER_RATIO,
      },
      randomUnit,
    ),
    !expiredByDeadline && "retryAfterMs" in classified && classified.retryAfterMs !== undefined
      ? classified.retryAfterMs
      : 0,
  );

  const { deadlineMs: failDeadlineMs, timeoutMs: failTimeoutMs } = computeDeadlineMs(
    nowMs(),
    effectiveFinalDeadlineMs,
    5000,
  );
  if (failTimeoutMs <= 0) {
    return decideOnce(expiredByBatch ? "budget_expired_abandoned" : "lease_lost");
  }
  try {
    const failed = await awaitDbWithinDeadline("failJobAttempt", failDeadlineMs, nowMs, () =>
      repo.failJobAttempt(pool, {
        ...fence,
        errorCode: classified.code,
        permanent: classified.permanent,
        retryDelayMs,
        deadlineMs: failDeadlineMs,
        timeoutMs: failTimeoutMs,
        nowMs,
      }),
    );
    if (!failed.updated) {
      markLeaseLost("fail_fence_rejected");
      return decideOnce("lease_lost");
    }
    if (failed.nextStatus === "dead_letter") {
      logger.warn("worker.job_dead_lettered", {
        jobId: job.id,
        jobType: job.jobType,
        attempt: job.attemptCount,
        errorCode: classified.code,
      });
      return decideOnce(expiredByDeadline ? "timed_out_dead_letter" : "dead_letter");
    }
    logger.warn("worker.job_retried", {
      jobId: job.id,
      jobType: job.jobType,
      attempt: job.attemptCount,
      errorCode: classified.code,
      retryDelayMs,
    });
    return decideOnce(expiredByDeadline ? "timed_out_retried" : "retried");
  } catch (err) {
    if (err instanceof DbOperationWaitTimeoutError) {
      batchControl.triggerFatal("db_operation_deadline_exceeded");
      logger.error("worker.fail_deadline_exceeded", {
        jobId: job.id,
        jobType: job.jobType,
        errorCode: classified.code,
        ...toSafeErrorMeta(err),
      });
      return decideOnce("unresolved_non_cooperative");
    }
    logger.error("worker.fail_record_uncertain", {
      jobId: job.id,
      jobType: job.jobType,
      errorCode: classified.code,
      uncertainCommit: err instanceof QueueCommitOutcomeUncertainError,
      deadlineExceeded: err instanceof QueueOperationDeadlineError,
      ...toSafeErrorMeta(err),
    });
    return decideOnce("lease_lost");
  }
}

/**
 * Executes a single bounded batch using **capacity-aware claiming** and strict
 * monotonic deadline/watchdog/fatal-state supervision (Stage 08-R + 08-R2):
 * - Claims at most 1 job per available execution slot (zero prefetch queue).
 * - Independent monotonic lease-expiry watchdog aborts handlers even while a
 *   heartbeat RPC is hung unresolved (`FIX-S8R2-01`).
 * - Shared fatal batch state prevents any slot from starting new work once an
 *   `unresolved_non_cooperative` failure occurs (`FIX-S8R2-02`).
 * - Absolute monotonic shutdown grace deadline anchored to the first shutdown
 *   signal prevents late settlement from calling `completeJobSucceeded()` (`FIX-S8R2-03`).
 * - All DB calls and pending heartbeat awaits are bounded by nested batch,
 *   shutdown, lease, and finalisation budgets (`FIX-S8R2-04`).
 * - Never calls `process.exit()`.
 */
export async function runWorkerBatch({
  pool,
  config,
  registry,
  logger,
  signal,
  nowMs = () => performance.now(),
  randomUnit,
  repo: repoOverrides,
  finalisationAllowanceMs,
}: RunWorkerEngineOptions): Promise<WorkerBatchSummary> {
  const repo: QueueRepositoryOps = { ...DEFAULT_REPO_OPS, ...repoOverrides };
  const startedAt = nowMs();
  const batchDeadlineMs = startedAt + config.WORKER_BATCH_BUDGET_MS;
  const effectiveFinalAllowanceMs =
    finalisationAllowanceMs !== undefined
      ? Math.max(0, Math.floor(finalisationAllowanceMs))
      : Math.min(1000, config.WORKER_SHUTDOWN_GRACE_MS);

  // Anchor absolute monotonic shutdown deadline to the FIRST shutdown signal.
  let shutdownDeadlineMs: number | undefined;
  const captureShutdownDeadline = () => {
    if (shutdownDeadlineMs === undefined) {
      shutdownDeadlineMs = nowMs() + config.WORKER_SHUTDOWN_GRACE_MS;
    }
  };
  if (signal?.aborted) {
    captureShutdownDeadline();
  }
  const onBatchShutdown = () => {
    captureShutdownDeadline();
  };
  signal?.addEventListener("abort", onBatchShutdown, { once: true });

  const fatalController = new AbortController();
  const batchControl: BatchControl = {
    noMoreClaims: false,
    fatalUnresolved: false,
    fatalSignal: fatalController.signal,
    triggerFatal(reason: string) {
      if (batchControl.fatalUnresolved) return;
      batchControl.fatalUnresolved = true;
      batchControl.noMoreClaims = true;
      if (!fatalController.signal.aborted) {
        const err = new Error(reason);
        err.name = "AbortError";
        fatalController.abort(err);
      }
    },
    getShutdownDeadlineMs: () => shutdownDeadlineMs,
    isShutdownRequested: () => Boolean(signal?.aborted) || shutdownDeadlineMs !== undefined,
    isShutdownGraceExpired: () => shutdownDeadlineMs !== undefined && nowMs() >= shutdownDeadlineMs,
  };

  const summary: WorkerBatchSummary = {
    status: "completed",
    claimed: 0,
    succeeded: 0,
    retried: 0,
    deadLettered: 0,
    timedOut: 0,
    leaseLost: 0,
    skippedStaleBeforeStart: 0,
    reclaimedExpired: 0,
    reclaimedDeadLettered: 0,
    abandonedOnBudget: 0,
    abandonedOnShutdown: 0,
    unresolvedNonCooperative: 0,
    hasUnresolvedWork: false,
    drainIncomplete: false,
    maxConcurrentHandlers: 0,
    maxOutstandingClaims: 0,
    durationMs: 0,
  };

  const setNonFatalStatus = (
    next: Exclude<WorkerBatchSummary["status"], "unresolved_non_cooperative">,
  ) => {
    if (summary.status === "completed") {
      summary.status = next;
    }
  };

  try {
    if (batchControl.isShutdownRequested()) {
      setNonFatalStatus("aborted");
      return summary;
    }

    const { deadlineMs: reclaimDeadlineMs, timeoutMs: reclaimTimeoutMs } = computeDeadlineMs(
      nowMs(),
      batchDeadlineMs,
      5000,
    );
    if (reclaimTimeoutMs <= 0) {
      setNonFatalStatus("budget_exhausted");
      return summary;
    }

    let reclaimed: { requeued: number; deadLettered: number };
    try {
      reclaimed = await awaitDbWithinDeadline(
        "reclaimExpiredLeases",
        reclaimDeadlineMs,
        nowMs,
        () =>
          repo.reclaimExpiredLeases(pool, {
            limit: config.WORKER_BATCH_SIZE,
            deadlineMs: reclaimDeadlineMs,
            timeoutMs: reclaimTimeoutMs,
            nowMs,
          }),
      );
    } catch (err) {
      if (err instanceof DbOperationWaitTimeoutError) {
        batchControl.triggerFatal("db_operation_deadline_exceeded");
        summary.hasUnresolvedWork = true;
        summary.status = "unresolved_non_cooperative";
        logger.error("worker.reclaim_deadline_exceeded", { ...toSafeErrorMeta(err) });
        return summary;
      }
      throw err;
    }
    summary.reclaimedExpired = reclaimed.requeued;
    summary.reclaimedDeadLettered = reclaimed.deadLettered;
    if (reclaimed.requeued > 0 || reclaimed.deadLettered > 0) {
      logger.info("worker.leases_reclaimed", {
        requeued: reclaimed.requeued,
        deadLettered: reclaimed.deadLettered,
      });
    }

    if (batchControl.isShutdownRequested()) {
      setNonFatalStatus("aborted");
      return summary;
    }
    if (nowMs() >= batchDeadlineMs) {
      setNonFatalStatus("budget_exhausted");
      return summary;
    }

    let totalReserved = 0;
    let outstandingClaims = 0;
    let activeHandlers = 0;
    const slotCount = Math.min(config.WORKER_CONCURRENCY, config.WORKER_BATCH_SIZE);

    const runSlot = async () => {
      while (!batchControl.noMoreClaims && !batchControl.fatalUnresolved) {
        if (batchControl.isShutdownRequested()) {
          batchControl.noMoreClaims = true;
          setNonFatalStatus("aborted");
          return;
        }
        if (nowMs() >= batchDeadlineMs) {
          batchControl.noMoreClaims = true;
          setNonFatalStatus("budget_exhausted");
          return;
        }
        // FIX-S19R-01: Do not claim a job when insufficient execution time remains.
        // - Always respects explicit `WORKER_MIN_CLAIM_BUDGET_MS` (including before the 1st claim).
        // - After at least one job has already run in the batch, require a full
        //   `WORKER_HANDLER_TIMEOUT_MS` remaining so a tail job isn't started only to be cut off.
        const remainingBeforeClaimMs = batchDeadlineMs - nowMs();
        const explicitMinClaimMs = config.WORKER_MIN_CLAIM_BUDGET_MS ?? 0;
        const requiredClaimBudgetMs =
          summary.claimed > 0
            ? Math.max(explicitMinClaimMs, config.WORKER_HANDLER_TIMEOUT_MS)
            : explicitMinClaimMs;
        if (requiredClaimBudgetMs > 0 && remainingBeforeClaimMs < requiredClaimBudgetMs) {
          batchControl.noMoreClaims = true;
          summary.drainIncomplete = true;
          if (summary.claimed === 0) {
            setNonFatalStatus("budget_exhausted");
          }
          logger.info("worker.claim_skipped_insufficient_budget", {
            remainingMs: Math.max(0, Math.floor(remainingBeforeClaimMs)),
            requiredMs: requiredClaimBudgetMs,
            alreadyClaimed: summary.claimed,
          });
          return;
        }
        if (totalReserved >= config.WORKER_BATCH_SIZE) {
          summary.drainIncomplete = true;
          return;
        }

        // Synchronously reserve 1 batch slot BEFORE awaiting claimJobs().
        totalReserved += 1;
        outstandingClaims += 1;
        summary.maxOutstandingClaims = Math.max(summary.maxOutstandingClaims, outstandingClaims);

        const claimStartedAtMs = nowMs();
        const { deadlineMs: claimDeadlineMs, timeoutMs: claimTimeoutMs } = computeDeadlineMs(
          claimStartedAtMs,
          batchDeadlineMs,
          5000,
        );
        if (claimTimeoutMs <= 0) {
          outstandingClaims -= 1;
          totalReserved -= 1;
          batchControl.noMoreClaims = true;
          setNonFatalStatus("budget_exhausted");
          return;
        }

        let claimed: ClaimedBackgroundJob[];
        try {
          const supportedJobTypes = registry.listTypes();
          claimed = await awaitDbWithinDeadline("claimJobs", claimDeadlineMs, nowMs, () =>
            repo.claimJobs(pool, {
              workerId: config.WORKER_ID,
              batchSize: 1,
              leaseDurationMs: config.WORKER_LEASE_DURATION_MS,
              ...(supportedJobTypes.length > 0 ? { supportedJobTypes } : {}),
              deadlineMs: claimDeadlineMs,
              timeoutMs: claimTimeoutMs,
              nowMs,
            }),
          );
        } catch (err) {
          outstandingClaims -= 1;
          totalReserved -= 1;
          batchControl.noMoreClaims = true;
          if (err instanceof DbOperationWaitTimeoutError) {
            batchControl.triggerFatal("db_operation_deadline_exceeded");
            summary.hasUnresolvedWork = true;
            summary.status = "unresolved_non_cooperative";
            logger.error("worker.claim_deadline_exceeded", { ...toSafeErrorMeta(err) });
            return;
          }
          if (nowMs() >= batchDeadlineMs) {
            setNonFatalStatus("budget_exhausted");
          }
          logger.error("worker.claim_error", { ...toSafeErrorMeta(err) });
          throw err;
        }

        if (claimed.length === 0) {
          // Ordinary empty queue stop: does NOT invalidate legitimate reserved work in other slots.
          outstandingClaims -= 1;
          totalReserved -= 1;
          batchControl.noMoreClaims = true;
          return;
        }

        const job = claimed[0]!;
        summary.claimed += 1;

        // FIX-S8R2-02: Recheck fatal, shutdown, and batch budget AFTER claim resolves!
        if (batchControl.fatalUnresolved) {
          outstandingClaims -= 1;
          summary.abandonedOnShutdown += 1;
          return;
        }
        if (batchControl.isShutdownRequested()) {
          outstandingClaims -= 1;
          summary.abandonedOnShutdown += 1;
          batchControl.noMoreClaims = true;
          setNonFatalStatus("aborted");
          return;
        }
        if (nowMs() >= batchDeadlineMs) {
          outstandingClaims -= 1;
          summary.abandonedOnBudget += 1;
          batchControl.noMoreClaims = true;
          setNonFatalStatus("budget_exhausted");
          return;
        }

        activeHandlers += 1;
        summary.maxConcurrentHandlers = Math.max(summary.maxConcurrentHandlers, activeHandlers);
        let result: { outcome: JobExecutionOutcome };
        try {
          result = await executeClaimedJob(
            pool,
            job,
            claimStartedAtMs,
            batchDeadlineMs,
            effectiveFinalAllowanceMs,
            batchControl,
            config,
            registry,
            logger,
            signal,
            nowMs,
            randomUnit,
            repo,
          );
        } finally {
          activeHandlers -= 1;
          outstandingClaims -= 1;
        }

        switch (result.outcome) {
          case "succeeded":
            summary.succeeded += 1;
            break;
          case "retried":
            summary.retried += 1;
            break;
          case "timed_out_retried":
            summary.retried += 1;
            summary.timedOut += 1;
            break;
          case "dead_letter":
            summary.deadLettered += 1;
            break;
          case "timed_out_dead_letter":
            summary.deadLettered += 1;
            summary.timedOut += 1;
            break;
          case "lease_lost":
            summary.leaseLost += 1;
            break;
          case "skipped_stale_before_start":
            summary.skippedStaleBeforeStart += 1;
            summary.leaseLost += 1;
            break;
          case "fatal_aborted_before_start":
            summary.abandonedOnShutdown += 1;
            break;
          case "budget_expired_abandoned":
            summary.abandonedOnBudget += 1;
            batchControl.noMoreClaims = true;
            setNonFatalStatus("budget_exhausted");
            break;
          case "shutdown_abandoned":
            summary.abandonedOnShutdown += 1;
            batchControl.noMoreClaims = true;
            setNonFatalStatus("shutdown_grace_exceeded");
            break;
          case "unresolved_non_cooperative":
            summary.unresolvedNonCooperative += 1;
            summary.hasUnresolvedWork = true;
            batchControl.triggerFatal("unresolved_non_cooperative");
            summary.status = "unresolved_non_cooperative";
            break;
        }
      }
    };

    const slotResults = await Promise.allSettled(
      Array.from({ length: slotCount }, () => runSlot()),
    );

    if (batchControl.fatalUnresolved) {
      summary.hasUnresolvedWork = true;
      summary.status = "unresolved_non_cooperative";
    }

    if (!summary.hasUnresolvedWork) {
      const rejected = slotResults.find((r) => r.status === "rejected");
      if (rejected && rejected.status === "rejected") {
        throw rejected.reason;
      }
    }
    return summary;
  } finally {
    signal?.removeEventListener("abort", onBatchShutdown);
    summary.durationMs = Math.max(0, Math.round(nowMs() - startedAt));
    logger.info("worker.batch_complete", {
      ...summary,
      rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    });
  }
}

export interface ContinuousRunSummary {
  status: "stopped" | "unresolved_failure";
  batchesRun: number;
  totalClaimed: number;
  totalSucceeded: number;
  totalRetried: number;
  totalDeadLettered: number;
  totalTimedOut: number;
  totalLeaseLost: number;
  totalAbandonedOnShutdown: number;
  totalUnresolvedNonCooperative: number;
  hasUnresolvedWork: boolean;
}

/**
 * Runs the worker continuously using bounded idle polling backoff until
 * `signal` is aborted OR an unrecoverable unresolved execution occurs.
 */
export async function runWorkerContinuous(
  options: RunWorkerEngineOptions,
): Promise<ContinuousRunSummary> {
  const { config, logger, signal } = options;
  const sleepFn = options.sleep ?? abortableSleep;

  let currentDelayMs = config.WORKER_POLL_INTERVAL_MS;
  const summary: ContinuousRunSummary = {
    status: "stopped",
    batchesRun: 0,
    totalClaimed: 0,
    totalSucceeded: 0,
    totalRetried: 0,
    totalDeadLettered: 0,
    totalTimedOut: 0,
    totalLeaseLost: 0,
    totalAbandonedOnShutdown: 0,
    totalUnresolvedNonCooperative: 0,
    hasUnresolvedWork: false,
  };

  logger.info("worker.continuous_started", {
    workerId: config.WORKER_ID,
    concurrency: config.WORKER_CONCURRENCY,
    batchSize: config.WORKER_BATCH_SIZE,
    pollIntervalMs: config.WORKER_POLL_INTERVAL_MS,
    maxPollIntervalMs: config.WORKER_MAX_POLL_INTERVAL_MS,
  });

  while (!signal?.aborted) {
    try {
      const batch = await runWorkerBatch(options);
      summary.batchesRun += 1;
      summary.totalClaimed += batch.claimed;
      summary.totalSucceeded += batch.succeeded;
      summary.totalRetried += batch.retried;
      summary.totalDeadLettered += batch.deadLettered;
      summary.totalTimedOut += batch.timedOut;
      summary.totalLeaseLost += batch.leaseLost;
      summary.totalAbandonedOnShutdown += batch.abandonedOnShutdown;
      summary.totalUnresolvedNonCooperative += batch.unresolvedNonCooperative;

      // Never continue claiming work once an unresolved non-cooperative handler exists!
      if (batch.hasUnresolvedWork) {
        summary.hasUnresolvedWork = true;
        summary.status = "unresolved_failure";
        logger.error("worker.continuous_halted_unresolved", { ...summary });
        break;
      }

      // Only skip poll backoff when work was actually claimed by this worker.
      // Reclaiming expired leases alone must still back off so unsupported job
      // types cannot trigger a tight zero-delay DB spin loop.
      if (batch.claimed > 0) {
        currentDelayMs = config.WORKER_POLL_INTERVAL_MS;
        continue;
      }

      await sleepFn(currentDelayMs, signal);
      currentDelayMs = Math.min(config.WORKER_MAX_POLL_INTERVAL_MS, currentDelayMs * 2);
    } catch (err) {
      logger.error("worker.poll_error", { ...toSafeErrorMeta(err) });
      await sleepFn(currentDelayMs, signal);
      currentDelayMs = Math.min(config.WORKER_MAX_POLL_INTERVAL_MS, currentDelayMs * 2);
    }
  }

  logger.info("worker.stopped", { ...summary });
  return summary;
}
