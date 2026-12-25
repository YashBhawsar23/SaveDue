import {
  AI_LIMITS,
  APPROVED_PROVIDER_MODEL_LIMITS,
  formatZodIssues,
  nodeEnvSchema,
} from "@saved-resources/shared";
import { z } from "zod";

export const AI_PROVIDERS = ["disabled", "groq", "test-deterministic"] as const;
export type AiProviderKind = (typeof AI_PROVIDERS)[number];

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";

const aiConfigSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    AI_PROVIDER: z.enum(AI_PROVIDERS).default("disabled"),
    AI_API_KEY: z.string().trim().min(1).max(256).optional(),
    AI_MODEL: z.string().trim().min(1).max(AI_LIMITS.MAX_MODEL_NAME_CHARS).optional(),
    AI_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(30_000)
      .default(AI_LIMITS.PROVIDER_TIMEOUT_MS),
    AI_GLOBAL_RPM_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(AI_LIMITS.GLOBAL_RPM_LIMIT),
    AI_GLOBAL_RPD_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(100_000)
      .default(AI_LIMITS.GLOBAL_RPD_LIMIT),
    AI_GLOBAL_TPM_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000_000)
      .default(AI_LIMITS.GLOBAL_TPM_LIMIT),
    AI_GLOBAL_TPD_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(100_000_000)
      .default(AI_LIMITS.GLOBAL_TPD_LIMIT),
    AI_PER_USER_DAILY_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(1_000)
      .default(AI_LIMITS.PER_USER_DAILY_LIMIT),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && data.AI_PROVIDER === "test-deterministic") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_PROVIDER"],
        message: "test-deterministic provider is strictly forbidden in production.",
      });
    }
    if (data.AI_PROVIDER === "groq") {
      if (!data.AI_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_API_KEY"],
          message: "AI_API_KEY is required when AI_PROVIDER=groq.",
        });
      }
      const chosenModel = data.AI_MODEL ?? DEFAULT_GROQ_MODEL;
      const approvedModels = APPROVED_PROVIDER_MODEL_LIMITS.groq;
      if (!Object.hasOwn(approvedModels, chosenModel)) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_MODEL"],
          message: `Unverified Groq model "${chosenModel}". Approved free-tier models: ${Object.keys(approvedModels).join(", ")}.`,
        });
        return;
      }
      const ceiling = approvedModels[chosenModel as keyof typeof approvedModels];
      if (data.AI_GLOBAL_RPM_LIMIT > ceiling.maxRpm) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_GLOBAL_RPM_LIMIT"],
          message: `Exceeds approved free-tier ceiling (${ceiling.maxRpm} RPM) for ${chosenModel}.`,
        });
      }
      if (data.AI_GLOBAL_RPD_LIMIT > ceiling.maxRpd) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_GLOBAL_RPD_LIMIT"],
          message: `Exceeds approved free-tier ceiling (${ceiling.maxRpd} RPD) for ${chosenModel}.`,
        });
      }
      if (data.AI_GLOBAL_TPM_LIMIT > ceiling.maxTpm) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_GLOBAL_TPM_LIMIT"],
          message: `Exceeds approved free-tier ceiling (${ceiling.maxTpm} TPM) for ${chosenModel}.`,
        });
      }
      if (data.AI_GLOBAL_TPD_LIMIT > ceiling.maxTpd) {
        ctx.addIssue({
          code: "custom",
          path: ["AI_GLOBAL_TPD_LIMIT"],
          message: `Exceeds approved free-tier ceiling (${ceiling.maxTpd} TPD) for ${chosenModel}.`,
        });
      }
    }
  });

export interface AiWorkerConfig {
  provider: AiProviderKind;
  apiKey?: string;
  model: string;
  requestTimeoutMs: number;
  globalRpmLimit: number;
  globalRpdLimit: number;
  globalTpmLimit: number;
  globalTpdLimit: number;
  perUserDailyLimit: number;
}

/**
 * Validates worker-only AI configuration. Never echoes raw keys or values on error.
 * Production defaults to `disabled` until explicitly configured.
 * Rejects unverified models and budgets exceeding approved free-tier ceilings.
 */
export function loadAiWorkerConfig(env: NodeJS.ProcessEnv = process.env): AiWorkerConfig {
  const parsed = aiConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    AI_PROVIDER: env.AI_PROVIDER || undefined,
    AI_API_KEY: env.AI_API_KEY || undefined,
    AI_MODEL: env.AI_MODEL || undefined,
    AI_REQUEST_TIMEOUT_MS: env.AI_REQUEST_TIMEOUT_MS || undefined,
    AI_GLOBAL_RPM_LIMIT: env.AI_GLOBAL_RPM_LIMIT || undefined,
    AI_GLOBAL_RPD_LIMIT: env.AI_GLOBAL_RPD_LIMIT || undefined,
    AI_GLOBAL_TPM_LIMIT: env.AI_GLOBAL_TPM_LIMIT || undefined,
    AI_GLOBAL_TPD_LIMIT: env.AI_GLOBAL_TPD_LIMIT || undefined,
    AI_PER_USER_DAILY_LIMIT: env.AI_PER_USER_DAILY_LIMIT || undefined,
  });
  if (!parsed.success) {
    throw new Error(`Invalid AI configuration: ${formatZodIssues(parsed.error.issues)}`);
  }
  const d = parsed.data;
  const model =
    d.AI_MODEL ??
    (d.AI_PROVIDER === "groq"
      ? DEFAULT_GROQ_MODEL
      : d.AI_PROVIDER === "test-deterministic"
        ? "deterministic-fixture-v1"
        : "none");
  return {
    provider: d.AI_PROVIDER,
    ...(d.AI_API_KEY ? { apiKey: d.AI_API_KEY } : {}),
    model,
    requestTimeoutMs: d.AI_REQUEST_TIMEOUT_MS,
    globalRpmLimit: d.AI_GLOBAL_RPM_LIMIT,
    globalRpdLimit: d.AI_GLOBAL_RPD_LIMIT,
    globalTpmLimit: d.AI_GLOBAL_TPM_LIMIT,
    globalTpdLimit: d.AI_GLOBAL_TPD_LIMIT,
    perUserDailyLimit: d.AI_PER_USER_DAILY_LIMIT,
  };
}
