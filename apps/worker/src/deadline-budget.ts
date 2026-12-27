import type { WorkerConfig } from "./config.js";

/**
 * Pure monotonic end-to-end budget helpers shared by the worker entrypoint and
 * deterministic regression tests (FIX-S19R2-02).
 */
export function computeRemainingStageBudgetMs(params: {
  monotonicDeadlineMs: number | undefined;
  nowMs: number;
  stageCapMs: number;
  minUsableMs?: number;
}): number {
  const cap = Math.max(0, Math.floor(params.stageCapMs));
  if (params.monotonicDeadlineMs === undefined) {
    return cap;
  }
  const remaining = Math.floor(params.monotonicDeadlineMs - params.nowMs);
  const minUsable = params.minUsableMs ?? 0;
  if (remaining <= 0 || remaining < minUsable) {
    return 0;
  }
  return Math.min(cap, remaining);
}

export type EffectiveBatchBudgetResult =
  | { canRun: false; remainingMs: number; requiredMinMs: number }
  | { canRun: true; remainingMs: number; effectiveConfig: WorkerConfig };

/**
 * Derives the effective batch execution config strictly from remaining end-to-end
 * time AFTER database initialization, auto-enrichment reconciliation, and reminder
 * discovery have completed. Never claims work when insufficient budget remains.
 */
export function computeEffectiveBatchConfig(params: {
  baseConfig: WorkerConfig;
  monotonicDeadlineMs: number | undefined;
  nowMs: number;
}): EffectiveBatchBudgetResult {
  const { baseConfig, monotonicDeadlineMs, nowMs } = params;
  if (monotonicDeadlineMs === undefined) {
    return {
      canRun: true,
      remainingMs: baseConfig.WORKER_BATCH_BUDGET_MS,
      effectiveConfig: baseConfig,
    };
  }

  const remainingMs = Math.max(0, Math.floor(monotonicDeadlineMs - nowMs));
  const minClaimMs = baseConfig.WORKER_MIN_CLAIM_BUDGET_MS ?? 0;
  const requiredMinMs = Math.max(500, minClaimMs);

  if (remainingMs < requiredMinMs) {
    return { canRun: false, remainingMs, requiredMinMs };
  }

  const effectiveBatchBudgetMs = Math.min(baseConfig.WORKER_BATCH_BUDGET_MS, remainingMs);
  const effectiveHandlerTimeoutMs = Math.min(
    baseConfig.WORKER_HANDLER_TIMEOUT_MS,
    effectiveBatchBudgetMs,
  );
  const effectiveLeaseDurationMs = Math.max(
    baseConfig.WORKER_LEASE_DURATION_MS,
    effectiveHandlerTimeoutMs * 2,
  );
  const effectiveHeartbeatMs = Math.min(
    baseConfig.WORKER_HEARTBEAT_INTERVAL_MS,
    Math.max(1_000, Math.floor(effectiveLeaseDurationMs / 3)),
  );

  return {
    canRun: true,
    remainingMs,
    effectiveConfig: {
      ...baseConfig,
      WORKER_BATCH_BUDGET_MS: effectiveBatchBudgetMs,
      WORKER_HANDLER_TIMEOUT_MS: effectiveHandlerTimeoutMs,
      WORKER_LEASE_DURATION_MS: effectiveLeaseDurationMs,
      WORKER_HEARTBEAT_INTERVAL_MS: effectiveHeartbeatMs,
    },
  };
}
