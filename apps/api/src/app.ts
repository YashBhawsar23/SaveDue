import { randomUUID } from "node:crypto";
import { healthResponseSchema } from "@saved-resources/shared";
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { ApiConfig } from "./config.js";

export interface BuildAppOptions {
  logger?: FastifyServerOptions["logger"];
}

/**
 * Builds the Fastify API application without binding a network port.
 * Used by both the server entry point and injection-based tests.
 */
export function buildApp(config: ApiConfig, options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? {
      level: config.LOG_LEVEL,
    },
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

    request.log.error({ err: error, requestId: request.id, statusCode }, "Unhandled API error");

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
