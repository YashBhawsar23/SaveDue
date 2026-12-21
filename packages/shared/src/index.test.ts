import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatZodIssues, healthResponseSchema } from "./index.js";

describe("healthResponseSchema", () => {
  it("accepts the documented Stage 01 health response", () => {
    const parsed = healthResponseSchema.parse({ status: "ok", service: "api" });
    expect(parsed).toEqual({ status: "ok", service: "api" });
  });

  it("rejects unexpected status or extra misleading fields when strict check is applied", () => {
    expect(healthResponseSchema.safeParse({ status: "ready", service: "api" }).success).toBe(false);
    expect(healthResponseSchema.safeParse({ status: "ok", service: "worker" }).success).toBe(false);
    expect(
      healthResponseSchema.strict().safeParse({ status: "ok", service: "api", database: "ok" })
        .success,
    ).toBe(false);
  });
});

describe("formatZodIssues", () => {
  it("includes field path and reason without echoing raw input values", () => {
    const secretLikeValue = "SUPER_SECRET_INVALID_TOKEN_12345";
    const schema = z.object({
      API_PORT: z.coerce.number().int().min(1).max(65535),
    });

    const result = schema.safeParse({ API_PORT: secretLikeValue });
    expect(result.success).toBe(false);
    if (!result.success) {
      const formatted = formatZodIssues(result.error.issues);
      expect(formatted).toContain("API_PORT");
      expect(formatted).not.toContain(secretLikeValue);
    }
  });
});
