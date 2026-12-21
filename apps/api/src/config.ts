import { formatZodIssues, logLevelSchema, nodeEnvSchema } from "@saved-resources/shared";
import { z } from "zod";

const booleanStringSchema = z.enum(["true", "false"]).transform((value) => value === "true");

const apiConfigSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    LOG_LEVEL: logLevelSchema.default("info"),
    API_HOST: z.string().trim().min(1, "Must not be empty").default("127.0.0.1"),
    API_PORT: z.coerce
      .number()
      .int("Must be an integer")
      .min(1, "Must be between 1 and 65535")
      .max(65535, "Must be between 1 and 65535")
      .default(3001),
    API_DOCS_ENABLED: booleanStringSchema.optional(),
  })
  .transform((data) => ({
    NODE_ENV: data.NODE_ENV,
    LOG_LEVEL: data.LOG_LEVEL,
    API_HOST: data.API_HOST,
    API_PORT: data.API_PORT,
    API_DOCS_ENABLED: data.API_DOCS_ENABLED ?? data.NODE_ENV !== "production",
  }));

export type ApiConfig = z.infer<typeof apiConfigSchema>;

/**
 * Validates API process environment variables once at startup.
 * Throws a sanitised error message without echoing raw variable values.
 */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const result = apiConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    LOG_LEVEL: env.LOG_LEVEL || undefined,
    API_HOST: env.API_HOST || undefined,
    API_PORT: env.API_PORT || undefined,
    API_DOCS_ENABLED: env.API_DOCS_ENABLED || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid API configuration: ${formatZodIssues(result.error.issues)}`);
  }

  return result.data;
}
