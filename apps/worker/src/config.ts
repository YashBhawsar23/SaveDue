import { formatZodIssues, logLevelSchema, nodeEnvSchema } from "@saved-resources/shared";
import { z } from "zod";

const workerConfigSchema = z.object({
  NODE_ENV: nodeEnvSchema.default("development"),
  LOG_LEVEL: logLevelSchema.default("info"),
  // Stage 01 supports bounded smoke mode only; durable job queues arrive in Stage 08.
  WORKER_MODE: z.literal("smoke").default("smoke"),
});

export type WorkerConfig = z.infer<typeof workerConfigSchema>;

/**
 * Validates worker process environment variables once at startup.
 * Throws a sanitised error message without echoing raw variable values.
 */
export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const result = workerConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    LOG_LEVEL: env.LOG_LEVEL || undefined,
    WORKER_MODE: env.WORKER_MODE || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid worker configuration: ${formatZodIssues(result.error.issues)}`);
  }

  return result.data;
}
