import { randomUUID } from "node:crypto";
import { checkDatabaseReadiness, type DatabaseReadinessResult } from "@saved-resources/database";
import {
  APP_WORKING_NAME,
  errorResponseSchema,
  healthResponseSchema,
  notReadyResponseSchema,
  readyResponseSchema,
} from "@saved-resources/shared";
import { stripUrlQuery, toSafeErrorMeta } from "@saved-resources/shared/logging";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { Pool } from "pg";
import type { ApiConfig } from "./config.js";

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
  databasePool?: Pool;
  readinessTimeoutMs?: number;
  readinessCheck?: () => Promise<DatabaseReadinessResult>;
  enableDocs?: boolean;
}

const REDACTED_LOG_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['set-cookie']",
  "req.headers['x-api-key']",
  "res.headers['set-cookie']",
];

const DB_UNAVAILABLE_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ECONNRESET",
  "57P01",
  "57P02",
  "57P03",
  "08000",
  "08003",
  "08006",
]);

/**
 * Builds the Fastify API application without binding a network port.
 * Database pools and readiness checks are injected so tests never open
 * unintended connections or network listeners.
 */
export async function buildApp(
  config: ApiConfig,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const defaultLogger = {
    level: config.LOG_LEVEL,
    redact: { paths: REDACTED_LOG_PATHS, censor: "[REDACTED]" },
    serializers: {
      req(request: FastifyRequest) {
        return {
          method: request.method,
          path: stripUrlQuery(request.url),
          remoteAddress: request.ip,
        };
      },
      res(reply: { statusCode?: number }) {
        return {
          statusCode: reply.statusCode ?? 0,
        };
      },
    },
  };

  const logger =
    typeof options.logger === "boolean"
      ? options.logger
      : options.logger !== undefined
        ? { ...defaultLogger, ...options.logger }
        : defaultLogger;

  const enableDocs = options.enableDocs ?? config.API_DOCS_ENABLED;

  const app = Fastify({
    logger,
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024, // 1 MiB conservative default for Stage 02 foundation.
    logController: new LogController({
      disableRequestLogging: config.NODE_ENV === "test",
    }),
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  if (enableDocs) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: `${APP_WORKING_NAME} API (Working Title)`,
          description:
            "Stage 02 backend and PostgreSQL foundation API. Only implemented endpoints are listed.",
          version: "0.2.0",
        },
        tags: [{ name: "Operations", description: "Process liveness and database readiness" }],
      },
      transform: jsonSchemaTransform,
    });

    await app.register(swaggerUi, {
      routePrefix: "/docs",
    });

    app.get(
      "/openapi.json",
      {
        schema: {
          hide: true,
        },
      },
      async () => {
        return app.swagger();
      },
    );
  }

  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/health",
    {
      schema: {
        tags: ["Operations"],
        summary: "API liveness probe",
        description:
          "Indicates whether the API process is running (independent of database state).",
        response: {
          200: healthResponseSchema,
        },
      },
    },
    async () => {
      return {
        status: "ok" as const,
        service: "api" as const,
      };
    },
  );

  const runReadinessCheck =
    options.readinessCheck ??
    (() =>
      checkDatabaseReadiness(options.databasePool, {
        timeoutMs: options.readinessTimeoutMs ?? 2000,
      }));

  typed.get(
    "/ready",
    {
      schema: {
        tags: ["Operations"],
        summary: "API readiness probe",
        description:
          "Verifies database connectivity and required Stage 02 foundational migration state.",
        response: {
          200: readyResponseSchema,
          503: notReadyResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await runReadinessCheck();
      if (result.ready) {
        return reply.status(200).send({
          status: "ready" as const,
          service: "api" as const,
        });
      }

      request.log.warn(
        {
          requestId: request.id,
          reason: result.reason,
        },
        "API readiness check failed",
      );

      return reply.status(503).send({
        status: "not_ready" as const,
        service: "api" as const,
      });
    },
  );

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send(
      errorResponseSchema.parse({
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
        },
        requestId: request.id,
      }),
    );
  });

  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: issue.instancePath || "(root)",
        message: typeof issue.message === "string" ? issue.message : "Invalid value",
      }));
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details,
        },
        requestId: request.id,
      });
    }

    const rawCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;

    const statusCode =
      rawCode && DB_UNAVAILABLE_CODES.has(rawCode)
        ? 503
        : typeof error === "object" &&
            error !== null &&
            "statusCode" in error &&
            typeof error.statusCode === "number" &&
            error.statusCode >= 400 &&
            error.statusCode < 600
          ? error.statusCode
          : 500;

    // Log strictly allowlisted non-sensitive error metadata; never dump raw
    // error objects, messages, stack traces, SQL text, parameters, or causes.
    request.log.error(
      {
        requestId: request.id,
        method: request.method,
        path: stripUrlQuery(request.url),
        ...toSafeErrorMeta(error, statusCode),
      },
      "Unhandled API error",
    );

    if (statusCode === 503) {
      return reply.status(503).send({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "The service is temporarily unavailable",
        },
        requestId: request.id,
      });
    }

    if (statusCode >= 500) {
      return reply.status(500).send({
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "An unexpected error occurred",
        },
        requestId: request.id,
      });
    }

    const safeMessage =
      config.NODE_ENV === "production"
        ? "Request could not be processed"
        : error instanceof Error
          ? error.message
          : "Request could not be processed";

    return reply.status(statusCode).send({
      error: {
        code: "REQUEST_ERROR",
        message: safeMessage,
      },
      requestId: request.id,
    });
  });

  return app;
}
