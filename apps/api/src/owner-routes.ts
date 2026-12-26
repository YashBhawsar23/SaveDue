import {
  OwnerDatabaseIdentityError,
  decodeOwnerUsersCursor,
  getOwnerAccountOverview,
  listOwnerUsers,
  type ExpectedOwnerDatabaseIdentity,
} from "@saved-resources/database";
import {
  errorResponseSchema,
  normalizeEmail,
  ownerOverviewResponseSchema,
  ownerUsersQuerySchema,
  ownerUsersResponseSchema,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Pool } from "pg";
import type { ApiConfig } from "./config.js";

/**
 * Fail-closed server-side owner identity check.
 * - Disabled by default (`OWNER_ADMIN_ENABLED` must be `true`).
 * - Requires immutable `OWNER_USER_ID` match AND verified email.
 * - Optional `OWNER_EXPECTED_EMAIL` acts solely as an additional binding;
 *   email alone NEVER grants owner access.
 */
export function isOwnerIdentity(
  config: Pick<ApiConfig, "OWNER_ADMIN_ENABLED" | "OWNER_USER_ID" | "OWNER_EXPECTED_EMAIL">,
  identity: { userId: string; email: string; emailVerified: boolean },
): boolean {
  if (!config.OWNER_ADMIN_ENABLED || !config.OWNER_USER_ID) {
    return false;
  }
  if (!identity.emailVerified) {
    return false;
  }
  if (identity.userId !== config.OWNER_USER_ID) {
    return false;
  }
  if (
    config.OWNER_EXPECTED_EMAIL &&
    normalizeEmail(identity.email) !== config.OWNER_EXPECTED_EMAIL
  ) {
    return false;
  }
  return true;
}

export interface RegisterOwnerRoutesOptions {
  config: ApiConfig;
  ownerPool: Pool | undefined;
  expectedOwnerIdentity: ExpectedOwnerDatabaseIdentity | undefined;
  requireVerifiedAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  enforceRateLimit: (
    request: FastifyRequest,
    reply: FastifyReply,
    scope: string,
    identifier: string,
    rule: { windowSeconds: number; max: number },
  ) => Promise<boolean>;
}

const OWNER_DB_ERROR_CODES = new Set([
  "42501",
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

function isOwnerDbUnavailableError(err: unknown): boolean {
  if (err instanceof OwnerDatabaseIdentityError) return true;
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && OWNER_DB_ERROR_CODES.has(code);
}

/**
 * Registers strictly read-only owner administration endpoints (`/api/owner/*`).
 * Always uses the dedicated least-privilege `ownerPool` with per-connection identity
 * and privilege verification — never falls back to `databasePool`.
 */
export function registerOwnerRoutes(
  app: FastifyInstance,
  options: RegisterOwnerRoutesOptions,
): void {
  const { config, ownerPool, expectedOwnerIdentity, requireVerifiedAuth, enforceRateLimit } =
    options;
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const ownerRateRule = {
    windowSeconds: config.OWNER_RATE_LIMIT_WINDOW_SECONDS,
    max: config.OWNER_RATE_LIMIT_READ_MAX,
  };

  const requireOwnerAuth = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!config.OWNER_ADMIN_ENABLED || !config.OWNER_USER_ID) {
      return reply.status(404).send({
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
        },
        requestId: request.id,
      });
    }

    await requireVerifiedAuth(request, reply);
    if (reply.sent) return;

    const ctx = request.authContext;
    if (!ctx || !isOwnerIdentity(config, ctx)) {
      request.log.warn(
        {
          requestId: request.id,
          userId: ctx?.userId ?? null,
          event: "owner.access_denied",
        },
        "Rejected non-owner request to owner endpoint",
      );
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "Owner access is required.",
        },
        requestId: request.id,
      });
    }

    if (!ownerPool || !expectedOwnerIdentity) {
      request.log.error(
        {
          requestId: request.id,
          event: "owner.pool_unavailable",
        },
        "Owner feature is enabled but verified read-only owner database pool is unavailable",
      );
      return reply.status(503).send({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Owner overview service is temporarily unavailable.",
        },
        requestId: request.id,
      });
    }
  };

  typed.get(
    "/api/owner/overview",
    {
      preHandler: [requireOwnerAuth],
      schema: {
        tags: ["Owner"],
        summary: "Read-only aggregate registered account metrics (owner only)",
        description:
          "Returns total, verified, unverified, and trailing 7-day / 30-day UTC account counts from one consistent database snapshot. Disabled by default; requires dedicated least-privilege owner DB role.",
        response: {
          200: ownerOverviewResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "owner:read", ctx.userId, ownerRateRule))) {
        return;
      }

      try {
        const overview = await getOwnerAccountOverview(ownerPool!, expectedOwnerIdentity!);
        return reply.status(200).send(overview);
      } catch (err) {
        if (isOwnerDbUnavailableError(err)) {
          request.log.warn(
            {
              requestId: request.id,
              event: "owner.overview_db_unavailable",
            },
            "Owner overview query failed due to database unavailability or privilege error",
          );
          return reply.status(503).send({
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Owner overview service is temporarily unavailable.",
            },
            requestId: request.id,
          });
        }
        throw err;
      }
    },
  );

  typed.get(
    "/api/owner/users",
    {
      preHandler: [requireOwnerAuth],
      schema: {
        tags: ["Owner"],
        summary: "Read-only bounded paginated registered account directory (owner only)",
        description:
          "Returns only account identifier, email address, verification status, and registration date using opaque keyset cursors that never contain email addresses.",
        querystring: ownerUsersQuerySchema,
        response: {
          200: ownerUsersResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "owner:read", ctx.userId, ownerRateRule))) {
        return;
      }

      let decodedCursor = null;
      if (request.query.cursor !== undefined) {
        decodedCursor = decodeOwnerUsersCursor(request.query.cursor);
        if (!decodedCursor) {
          return reply.status(400).send({
            error: {
              code: "INVALID_CURSOR",
              message: "Pagination cursor is invalid.",
            },
            requestId: request.id,
          });
        }
      }

      try {
        const result = await listOwnerUsers(ownerPool!, expectedOwnerIdentity!, {
          limit: request.query.limit,
          cursor: decodedCursor,
        });
        return reply.status(200).send(result);
      } catch (err) {
        if (isOwnerDbUnavailableError(err)) {
          request.log.warn(
            {
              requestId: request.id,
              event: "owner.users_db_unavailable",
            },
            "Owner users query failed due to database unavailability or privilege error",
          );
          return reply.status(503).send({
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Owner overview service is temporarily unavailable.",
            },
            requestId: request.id,
          });
        }
        throw err;
      }
    },
  );
}
