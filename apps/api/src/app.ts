import { randomUUID } from "node:crypto";
import { healthResponseSchema } from "@saved-resources/shared";
import { stripUrlQuery, toSafeErrorMeta } from "@saved-resources/shared/logging";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import type { ApiConfig } from "./config.js";

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
}

const REDACTED_LOG_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['set-cookie']",
  "req.headers['x-api-key']",
  "res.headers['set-cookie']",
];

/**
 * Builds the Fastify API application without binding a network port.
 * Used by both the server entry point and injection-based tests.
 */
export function buildApp(config: ApiConfig, options: BuildAppOptions = {}): FastifyInstance {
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

  const app = Fastify({
    logger,
    genReqId: () => randomUUID(),
    logController: new LogController({
      disableRequestLogging: config.NODE_ENV === "test",
    }),
  });

  app.get("/health", async () => {
    return healthResponseSchema.parse({
      status: "ok",
      service: "api",
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
      requestId: request.id,
    });
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 600
        ? error.statusCode
        : 500;

    // Log strictly allowlisted non-sensitive error metadata; never dump raw
    // error objects, messages, stack traces, custom fields, or nested causes.
    request.log.error(
      {
        requestId: request.id,
        method: request.method,
        path: stripUrlQuery(request.url),
        ...toSafeErrorMeta(error, statusCode),
      },
      "Unhandled API error",
    );

    if (statusCode >= 500) {
      return reply.status(statusCode).send({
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
