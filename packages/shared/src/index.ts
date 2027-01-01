import { z } from "zod";

export {
  APP_SLUG,
  APP_WORKING_NAME,
  APP_WORKING_TAGLINE,
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "./constants.js";
export * from "./auth-validation.js";
export * from "./auth.js";
export * from "./resource-url.js";
export * from "./resource-title.js";
export * from "./capture-handoff.js";
export * from "./seo.js";
export * from "./search-validation.js";
export * from "./resources.js";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("api"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const readyResponseSchema = z.object({
  status: z.literal("ready"),
  service: z.literal("api"),
});

export type ReadyResponse = z.infer<typeof readyResponseSchema>;

export const notReadyResponseSchema = z.object({
  status: z.literal("not_ready"),
  service: z.literal("api"),
});

export type NotReadyResponse = z.infer<typeof notReadyResponseSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z
      .array(
        z.object({
          path: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
  requestId: z.string().min(1),
});

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const logLevelSchema = z.enum([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
]);

export type LogLevel = z.infer<typeof logLevelSchema>;

export const nodeEnvSchema = z.enum(["development", "test", "production"]);

export type NodeEnv = z.infer<typeof nodeEnvSchema>;

/**
 * Formats Zod validation issues with field paths and messages only,
 * ensuring raw environment or secret input values are never echoed.
 */
export function formatZodIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

export * from "./organisation.js";
export * from "./jobs.js";
export * from "./extraction.js";
export * from "./extraction-schemas.js";
export * from "./enrichment.js";
export * from "./enrichment-schemas.js";
export * from "./reminders.js";
export * from "./reminders-schemas.js";
export * from "./email-templates.js";
export * from "./notifications.js";
export * from "./notifications-schemas.js";
export * from "./dashboard.js";
export * from "./intelligence.js";
export * from "./owner.js";
