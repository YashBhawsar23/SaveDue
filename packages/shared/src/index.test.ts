import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadRootEnv } from "./env.js";
import { formatZodIssues, healthResponseSchema } from "./index.js";
import { stripUrlQuery, toSafeErrorMeta } from "./logging.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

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

describe("loadRootEnv", () => {
  it("returns loaded: false cleanly when optional .env file is absent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-env-empty-"));
    tempDirs.push(dir);
    const target: NodeJS.ProcessEnv = {};
    const result = loadRootEnv({ rootDir: dir, targetEnv: target });
    expect(result.loaded).toBe(false);
    expect(target).toEqual({});
  });

  it("loads .env values while preserving explicit process environment precedence", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-env-load-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, ".env"),
      "# comment\nAPI_PORT=4010\nAPI_HOST=\"127.0.0.1\"\nLOG_LEVEL='debug'\n",
    );

    const target: NodeJS.ProcessEnv = { API_PORT: "5050" };
    const result = loadRootEnv({ rootDir: dir, targetEnv: target });
    expect(result.loaded).toBe(true);
    expect(target.API_PORT).toBe("5050");
    expect(target.API_HOST).toBe("127.0.0.1");
    expect(target.LOG_LEVEL).toBe("debug");
  });
});

describe("logging helpers", () => {
  it("strips query strings and fragments from request URLs", () => {
    expect(stripUrlQuery("/health?token=SECRET_QUERY#frag")).toBe("/health");
    expect(stripUrlQuery("/api/test#section")).toBe("/api/test");
    expect(stripUrlQuery("?token=only")).toBe("/");
  });

  it("omits sensitive exception messages, causes, stacks, and custom fields", () => {
    const cause = new Error("SECRET_CAUSE_PASSWORD");
    const err = Object.assign(new Error("SECRET_MESSAGE_TOKEN", { cause }), {
      code: "EADDRINUSE",
      statusCode: 500,
      secretPayload: "SECRET_CUSTOM_FIELD",
    });

    const meta = toSafeErrorMeta(err);
    expect(meta).toEqual({
      errorType: "Error",
      errorCode: "EADDRINUSE",
      statusCode: 500,
      hasCause: true,
    });
    const serialised = JSON.stringify(meta);
    expect(serialised).not.toContain("SECRET_MESSAGE_TOKEN");
    expect(serialised).not.toContain("SECRET_CAUSE_PASSWORD");
    expect(serialised).not.toContain("SECRET_CUSTOM_FIELD");
  });

  it("drops untrusted error codes that do not match strict allowlisted patterns", () => {
    const err = Object.assign(new Error("boom"), {
      name: "CustomSecretName",
      code: "SECRET_TOKEN_XYZ_999",
    });
    expect(toSafeErrorMeta(err)).toEqual({
      errorType: "Error",
      hasCause: false,
    });
  });

  it("accepts PostgreSQL 5-character SQLSTATE codes", () => {
    const err = Object.assign(new Error("permission denied"), {
      name: "DatabaseError",
      code: "42501",
    });
    expect(toSafeErrorMeta(err)).toEqual({
      errorType: "DatabaseError",
      errorCode: "42501",
      hasCause: false,
    });
  });
});
