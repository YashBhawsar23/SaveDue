import { z } from "zod";

export { APP_SLUG, APP_WORKING_NAME, APP_WORKING_TAGLINE } from "./constants.js";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("api"),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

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
