import { Writable } from "node:stream";
import {
  healthResponseSchema,
  notReadyResponseSchema,
  readyResponseSchema,
} from "@saved-resources/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { buildApp } from "./app.js";
import { loadApiConfig, type ApiConfig } from "./config.js";

const testConfig: ApiConfig = loadApiConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  API_HOST: "127.0.0.1",
  API_PORT: "3001",
  API_DOCS_ENABLED: "true",
});

let app: FastifyInstance | undefined;

afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
});

function createLogCapture() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });
  return {
    stream,
    getRaw: () => chunks.join(""),
    getLines: () =>
      chunks
        .join("")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe("GET /health and GET /ready", () => {
  it("returns 200 with documented JSON shape for /health", async () => {
    app = await buildApp(testConfig, { logger: false });

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(healthResponseSchema.strict().parse(response.json())).toEqual({
      status: "ok",
      service: "api",
    });
  });

  it("returns 503 not_ready when database is unavailable while /health stays 200", async () => {
    app = await buildApp(testConfig, {
      logger: false,
      readinessCheck: async () => ({ ready: false, reason: "connection_failed" }),
    });

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);

    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(503);
    expect(notReadyResponseSchema.strict().parse(ready.json())).toEqual({
      status: "not_ready",
      service: "api",
    });
  });

  it("returns 200 ready when readiness check succeeds", async () => {
    app = await buildApp(testConfig, {
      logger: false,
      readinessCheck: async () => ({ ready: true }),
    });

    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(200);
    expect(readyResponseSchema.strict().parse(ready.json())).toEqual({
      status: "ready",
      service: "api",
    });
  });
});

describe("OpenAPI documentation", () => {
  it("serves structurally valid OpenAPI JSON covering implemented routes only", async () => {
    app = await buildApp(testConfig, { logger: false, enableDocs: true });

    const res = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(res.statusCode).toBe(200);
    const spec = res.json<{
      openapi: string;
      info: { version: string };
      tags: Array<{ name: string }>;
      paths: Record<string, unknown>;
    }>();
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.version).toBe("0.5.0");
    expect(spec.tags.map((t) => t.name)).toEqual([
      "Operations",
      "Account",
      "Sessions",
      "Resources",
      "Organisation",
      "Owner",
    ]);
    expect(Object.keys(spec.paths).sort()).toEqual([
      "/api/account/delete",
      "/api/account/password",
      "/api/ai/preferences",
      "/api/categories",
      "/api/categories/{categoryId}",
      "/api/dashboard",
      "/api/me",
      "/api/notifications",
      "/api/notifications/preferences",
      "/api/notifications/read-all",
      "/api/notifications/unread-count",
      "/api/notifications/unsubscribe",
      "/api/notifications/{notificationId}",
      "/api/notifications/{notificationId}/read",
      "/api/owner/overview",
      "/api/owner/users",
      "/api/reminders",
      "/api/resources",
      "/api/resources/bulk",
      "/api/resources/{resourceId}",
      "/api/resources/{resourceId}/enrichment",
      "/api/resources/{resourceId}/enrichment/suggestions",
      "/api/resources/{resourceId}/extraction",
      "/api/resources/{resourceId}/related",
      "/api/resources/{resourceId}/reminder",
      "/api/resources/{resourceId}/reminder/cancel",
      "/api/resources/{resourceId}/reminder/complete",
      "/api/resources/{resourceId}/reminder/snooze",
      "/api/sessions",
      "/api/sessions/revoke-others",
      "/api/sessions/{sessionId}",
      "/api/tags",
      "/api/tags/{tagId}",
      "/health",
      "/ready",
    ]);
    expect(res.body).not.toContain("DATABASE_URL");
    expect(res.body).not.toContain("DATABASE_OWNER_URL");
    expect(res.body).not.toContain("OWNER_USER_ID");
    expect(res.body).not.toContain("OWNER_EXPECTED_EMAIL");
    expect(res.body).not.toContain("postgres://");
    expect(res.body).not.toContain("postgresql://");
  });

  it("disables OpenAPI and Swagger UI by default in production", async () => {
    const prodConfig: ApiConfig = {
      ...testConfig,
      NODE_ENV: "production",
      API_DOCS_ENABLED: false,
    };
    expect(prodConfig.API_DOCS_ENABLED).toBe(false);

    app = await buildApp(prodConfig, { logger: false });
    expect((await app.inject({ method: "GET", url: "/openapi.json" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/docs" })).statusCode).toBe(404);
  });
});

describe("validation, unknown routes, and logging safety", () => {
  it("returns 404 with structured error body and requestId", async () => {
    app = await buildApp(testConfig, { logger: false });

    const response = await app.inject({ method: "GET", url: "/does-not-exist" });
    expect(response.statusCode).toBe(404);
    const body = response.json<{ error: { code: string; message: string }; requestId: string }>();
    expect(body.error).toEqual({ code: "NOT_FOUND", message: "Route not found" });
    expect(body.requestId.length).toBeGreaterThan(0);
  });

  it("returns 400 VALIDATION_ERROR without echoing rejected sensitive values", async () => {
    app = await buildApp(testConfig, { logger: false });
    app.post(
      "/validate-check",
      {
        schema: {
          body: z.object({ port: z.number().int().min(1) }),
        },
      },
      async () => ({ ok: true }),
    );

    const secretInput = "SYNTHETIC_BAD_INPUT_999";
    const response = await app.inject({
      method: "POST",
      url: "/validate-check",
      payload: { port: secretInput },
    });

    expect(response.statusCode).toBe(400);
    const body = response.json<{ error: { code: string; message: string }; requestId: string }>();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body).not.toContain(secretInput);
  });

  it("maps database connectivity errors to sanitised 503 SERVICE_UNAVAILABLE", async () => {
    const capture = createLogCapture();
    app = await buildApp(
      { ...testConfig, NODE_ENV: "production", LOG_LEVEL: "info" },
      { logger: { level: "info", stream: capture.stream } },
    );
    app.get("/db-down", async () => {
      throw Object.assign(new Error("connect ECONNREFUSED postgres://u:SECRET_PW@host/db"), {
        code: "ECONNREFUSED",
      });
    });

    const response = await app.inject({ method: "GET", url: "/db-down" });
    expect(response.statusCode).toBe(503);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(response.body).not.toContain("SECRET_PW");
    expect(capture.getRaw()).not.toContain("SECRET_PW");
  });

  it("sanitises internal exception messages, nested causes, headers, and query strings from responses and real logs", async () => {
    const secrets = {
      msg: "SYNTHETIC_ERR_MSG_SECRET_01",
      cause: "SYNTHETIC_CAUSE_SECRET_02",
      prop: "SYNTHETIC_CUSTOM_PROP_SECRET_03",
      auth: "SYNTHETIC_BEARER_TOKEN_04",
      cookie: "SYNTHETIC_SESSION_COOKIE_05",
      query: "SYNTHETIC_QUERY_TOKEN_06",
    };

    const capture = createLogCapture();
    app = await buildApp(
      { ...testConfig, NODE_ENV: "production", LOG_LEVEL: "info" },
      { logger: { level: "info", stream: capture.stream } },
    );

    app.get("/boom", async () => {
      const cause = new Error(secrets.cause);
      const err = Object.assign(new Error(secrets.msg, { cause }), {
        code: "ERR_TEST_CODE",
        secretPayload: secrets.prop,
      });
      throw err;
    });

    const response = await app.inject({
      method: "GET",
      url: `/boom?token=${secrets.query}`,
      headers: {
        authorization: `Bearer ${secrets.auth}`,
        cookie: `session=${secrets.cookie}`,
      },
    });

    expect(response.statusCode).toBe(500);
    const body = response.json<{ error: { code: string; message: string }; requestId: string }>();
    expect(body.error).toEqual({
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred",
    });

    const rawLogs = capture.getRaw();
    for (const secretValue of Object.values(secrets)) {
      expect(response.body).not.toContain(secretValue);
      expect(rawLogs).not.toContain(secretValue);
    }

    const errorLog = capture.getLines().find((line) => line.msg === "Unhandled API error");
    expect(errorLog).toMatchObject({
      requestId: body.requestId,
      method: "GET",
      path: "/[redacted]",
      errorType: "Error",
      errorCode: "ERR_TEST_CODE",
      statusCode: 500,
      hasCause: true,
    });
  });
});

describe("loadApiConfig", () => {
  it("returns safe local defaults when optional variables are unset", () => {
    expect(loadApiConfig({})).toMatchObject({
      NODE_ENV: "development",
      LOG_LEVEL: "info",
      API_HOST: "127.0.0.1",
      API_PORT: 3001,
      API_DOCS_ENABLED: true,
      APP_PUBLIC_ORIGIN: "http://127.0.0.1:5173",
      API_PUBLIC_ORIGIN: "http://127.0.0.1:5173",
      TRUSTED_ORIGINS: ["http://127.0.0.1:5173"],
      AUTH_TRUST_PROXY: false,
      EMAIL_TRANSPORT: "local-outbox",
      SESSION_EXPIRES_IN_SECONDS: 604800,
      SESSION_UPDATE_AGE_SECONDS: 86400,
      SESSION_ABSOLUTE_MAX_SECONDS: 2592000,
      SESSION_FRESH_AGE_SECONDS: 3600,
      EMAIL_VERIFICATION_EXPIRES_IN_SECONDS: 86400,
      PASSWORD_RESET_EXPIRES_IN_SECONDS: 1800,
      AUTH_RATE_LIMIT_ENABLED: true,
    });
    expect(loadApiConfig({}).BETTER_AUTH_SECRET).toBeUndefined();
  });

  it("rejects invalid port and environment values without echoing raw input", () => {
    const badPort = "SECRET_PORT_VALUE_XYZ";
    expect(() => loadApiConfig({ API_PORT: badPort })).toThrow(/API_PORT/);
    expect(() => loadApiConfig({ API_PORT: badPort })).not.toThrow(/SECRET_PORT_VALUE_XYZ/);
    expect(() => loadApiConfig({ API_PORT: "99999" })).toThrow(/API_PORT/);
    expect(() => loadApiConfig({ NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadApiConfig({ LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
    expect(() => loadApiConfig({ API_DOCS_ENABLED: "yes" })).toThrow(/API_DOCS_ENABLED/);
  });
});

it("sanitises organisation errors even in development and maps only known lock states", async () => {
  const capture = createLogCapture();
  app = await buildApp(testConfig, { logger: { level: "info", stream: capture.stream } });
  for (const [code, status] of [
    ["55P03", 503],
    ["40P01", 503],
    ["23503", 500],
    ["INVALID_BODY", 400],
  ] as const) {
    app.get("/api/tags/test/" + code, async () => {
      throw Object.assign(new Error("private-marker"), {
        code,
        statusCode: status === 400 ? 400 : 500,
      });
    });
  }
  for (const [code, status] of [
    ["55P03", 503],
    ["40P01", 503],
    ["23503", 500],
    ["INVALID_BODY", 400],
  ] as const) {
    const result = await app.inject({ url: "/api/tags/test/" + code });
    expect(result.statusCode).toBe(status);
    if (status === 503) expect(result.headers["retry-after"]).toBe("1");
    expect(result.body).not.toContain("private-marker");
  }
  expect(capture.getRaw()).not.toContain("private-marker");
});
