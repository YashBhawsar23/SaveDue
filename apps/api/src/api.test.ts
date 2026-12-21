import { Writable } from "node:stream";
import { healthResponseSchema } from "@saved-resources/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { loadApiConfig, type ApiConfig } from "./config.js";

const testConfig: ApiConfig = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  API_HOST: "127.0.0.1",
  API_PORT: 3001,
};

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

describe("GET /health", () => {
  it("returns 200 with documented JSON shape and no sensitive metadata", async () => {
    app = buildApp(testConfig, { logger: false });

    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");

    const body: unknown = response.json();
    expect(healthResponseSchema.strict().parse(body)).toEqual({
      status: "ok",
      service: "api",
    });
  });
});

describe("unknown routes", () => {
  it("returns 404 with structured error body and requestId", async () => {
    app = buildApp(testConfig, { logger: false });

    const response = await app.inject({
      method: "GET",
      url: "/does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain("application/json");

    const body = response.json<{ error: { code: string; message: string }; requestId: string }>();
    expect(body.error).toEqual({
      code: "NOT_FOUND",
      message: "Route not found",
    });
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
  });
});

describe("unexpected error handling and logging safety", () => {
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
    app = buildApp(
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
    expect(typeof body.requestId).toBe("string");

    const rawLogs = capture.getRaw();
    for (const secretValue of Object.values(secrets)) {
      expect(response.body).not.toContain(secretValue);
      expect(rawLogs).not.toContain(secretValue);
    }

    const lines = capture.getLines();
    const errorLog = lines.find((line) => line.msg === "Unhandled API error");
    expect(errorLog).toBeDefined();
    expect(errorLog).toMatchObject({
      requestId: body.requestId,
      method: "GET",
      path: "/boom",
      errorType: "Error",
      errorCode: "ERR_TEST_CODE",
      statusCode: 500,
      hasCause: true,
    });
  });

  it("also hides internal details on 500 errors during development", async () => {
    const capture = createLogCapture();
    app = buildApp(
      { ...testConfig, NODE_ENV: "development", LOG_LEVEL: "info" },
      { logger: { level: "info", stream: capture.stream } },
    );
    app.get("/boom", async () => {
      throw new Error("INTERNAL_DIAGNOSTIC_ONLY");
    });

    const response = await app.inject({
      method: "GET",
      url: "/boom",
    });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("INTERNAL_DIAGNOSTIC_ONLY");
    expect(capture.getRaw()).not.toContain("INTERNAL_DIAGNOSTIC_ONLY");
  });
});

describe("loadApiConfig", () => {
  it("returns safe local defaults when optional variables are unset", () => {
    const config = loadApiConfig({});
    expect(config).toEqual({
      NODE_ENV: "development",
      LOG_LEVEL: "info",
      API_HOST: "127.0.0.1",
      API_PORT: 3001,
    });
  });

  it("rejects invalid port and environment values without echoing raw input", () => {
    const badPort = "SECRET_PORT_VALUE_XYZ";
    expect(() => loadApiConfig({ API_PORT: badPort })).toThrow(/API_PORT/);
    expect(() => loadApiConfig({ API_PORT: badPort })).not.toThrow(/SECRET_PORT_VALUE_XYZ/);

    expect(() => loadApiConfig({ API_PORT: "99999" })).toThrow(/API_PORT/);
    expect(() => loadApiConfig({ NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
    expect(() => loadApiConfig({ LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
  });
});
