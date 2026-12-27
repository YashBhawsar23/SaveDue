import { randomBytes } from "node:crypto";
import os from "node:os";
import {
  JOB_LIMITS,
  formatZodIssues,
  logLevelSchema,
  nodeEnvSchema,
  validateQueueTimingPolicy,
} from "@saved-resources/shared";
import { z } from "zod";

export const WORKER_MODES = [
  "smoke",
  "batch",
  "dispatch",
  "continuous",
  "inspect",
  "cleanup",
] as const;
export type WorkerMode = (typeof WORKER_MODES)[number];

function defaultWorkerId(): string {
  const host = os
    .hostname()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 48);
  const suffix = randomBytes(4).toString("hex");
  return `${host || "worker"}-${process.pid}-${suffix}`.slice(0, JOB_LIMITS.MAX_LEASE_OWNER_LENGTH);
}

const workerConfigSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    LOG_LEVEL: logLevelSchema.default("info"),
    WORKER_MODE: z.enum(WORKER_MODES).default("smoke"),
    WORKER_ID: z
      .string()
      .trim()
      .min(1)
      .max(JOB_LIMITS.MAX_LEASE_OWNER_LENGTH)
      .regex(
        /^[a-zA-Z0-9_.:-]+$/,
        "WORKER_ID may contain only letters, digits, '_', '.', ':', or '-'.",
      )
      .optional(),
    WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(JOB_LIMITS.MAX_CONCURRENCY)
      .default(JOB_LIMITS.DEFAULT_CONCURRENCY),
    WORKER_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(JOB_LIMITS.MAX_BATCH_SIZE)
      .default(JOB_LIMITS.DEFAULT_BATCH_SIZE),
    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(2_000),
    WORKER_MAX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(300_000).default(30_000),
    WORKER_LEASE_DURATION_MS: z.coerce.number().int().min(5_000).max(300_000).default(30_000),
    WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1_000).max(120_000).default(10_000),
    WORKER_HANDLER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    WORKER_BATCH_BUDGET_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
    WORKER_MIN_CLAIM_BUDGET_MS: z.coerce.number().int().min(0).max(300_000).default(0),
    WORKER_DEADLINE_AT_MS: z.coerce.number().int().positive().optional(),
    WORKER_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
    WORKER_RETRY_BASE_DELAY_MS: z.coerce.number().int().min(100).max(300_000).default(5_000),
    WORKER_RETRY_MAX_DELAY_MS: z.coerce.number().int().min(100).max(3_600_000).default(300_000),
    WORKER_RETRY_JITTER_RATIO: z.coerce.number().min(0).max(0.5).default(0.2),
    WORKER_RETENTION_MAX_AGE_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(365 * 24 * 60 * 60 * 1000)
      .default(7 * 24 * 60 * 60 * 1000),
    WORKER_CLEANUP_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(JOB_LIMITS.MAX_CLEANUP_BATCH_SIZE)
      .default(JOB_LIMITS.DEFAULT_CLEANUP_BATCH_SIZE),
  })
  .superRefine((data, ctx) => {
    const timing = validateQueueTimingPolicy({
      leaseDurationMs: data.WORKER_LEASE_DURATION_MS,
      heartbeatIntervalMs: data.WORKER_HEARTBEAT_INTERVAL_MS,
      handlerTimeoutMs: data.WORKER_HANDLER_TIMEOUT_MS,
      batchBudgetMs: data.WORKER_BATCH_BUDGET_MS,
      shutdownGraceMs: data.WORKER_SHUTDOWN_GRACE_MS,
      pollIntervalMs: data.WORKER_POLL_INTERVAL_MS,
      maxPollIntervalMs: data.WORKER_MAX_POLL_INTERVAL_MS,
    });
    if (!timing.ok) {
      for (const issue of timing.issues) {
        ctx.addIssue({ code: "custom", path: ["timing"], message: issue });
      }
    }
    if (data.WORKER_RETRY_MAX_DELAY_MS < data.WORKER_RETRY_BASE_DELAY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["WORKER_RETRY_MAX_DELAY_MS"],
        message: "Must be greater than or equal to WORKER_RETRY_BASE_DELAY_MS.",
      });
    }
  });

export type WorkerConfig = Omit<
  z.infer<typeof workerConfigSchema>,
  "WORKER_ID" | "WORKER_MIN_CLAIM_BUDGET_MS" | "WORKER_DEADLINE_AT_MS"
> & {
  WORKER_ID: string;
  WORKER_MIN_CLAIM_BUDGET_MS?: number | undefined;
  WORKER_DEADLINE_AT_MS?: number | undefined;
};

export interface LoadWorkerConfigOptions {
  modeOverride?: string;
}

/**
 * Validates worker process environment variables once at startup.
 * Throws a sanitised error message without echoing raw variable values or secrets.
 */
export function loadWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: LoadWorkerConfigOptions = {},
): WorkerConfig {
  const result = workerConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    LOG_LEVEL: env.LOG_LEVEL || undefined,
    WORKER_MODE: options.modeOverride || env.WORKER_MODE || undefined,
    WORKER_ID: env.WORKER_ID || undefined,
    WORKER_CONCURRENCY: env.WORKER_CONCURRENCY || undefined,
    WORKER_BATCH_SIZE: env.WORKER_BATCH_SIZE || undefined,
    WORKER_POLL_INTERVAL_MS: env.WORKER_POLL_INTERVAL_MS || undefined,
    WORKER_MAX_POLL_INTERVAL_MS: env.WORKER_MAX_POLL_INTERVAL_MS || undefined,
    WORKER_LEASE_DURATION_MS: env.WORKER_LEASE_DURATION_MS || undefined,
    WORKER_HEARTBEAT_INTERVAL_MS: env.WORKER_HEARTBEAT_INTERVAL_MS || undefined,
    WORKER_HANDLER_TIMEOUT_MS: env.WORKER_HANDLER_TIMEOUT_MS || undefined,
    WORKER_BATCH_BUDGET_MS: env.WORKER_BATCH_BUDGET_MS || undefined,
    WORKER_MIN_CLAIM_BUDGET_MS: env.WORKER_MIN_CLAIM_BUDGET_MS || undefined,
    WORKER_DEADLINE_AT_MS: env.WORKER_DEADLINE_AT_MS || undefined,
    WORKER_SHUTDOWN_GRACE_MS: env.WORKER_SHUTDOWN_GRACE_MS || undefined,
    WORKER_RETRY_BASE_DELAY_MS: env.WORKER_RETRY_BASE_DELAY_MS || undefined,
    WORKER_RETRY_MAX_DELAY_MS: env.WORKER_RETRY_MAX_DELAY_MS || undefined,
    WORKER_RETRY_JITTER_RATIO: env.WORKER_RETRY_JITTER_RATIO || undefined,
    WORKER_RETENTION_MAX_AGE_MS: env.WORKER_RETENTION_MAX_AGE_MS || undefined,
    WORKER_CLEANUP_BATCH_SIZE: env.WORKER_CLEANUP_BATCH_SIZE || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid worker configuration: ${formatZodIssues(result.error.issues)}`);
  }

  return {
    ...result.data,
    WORKER_ID: result.data.WORKER_ID ?? defaultWorkerId(),
  };
}
