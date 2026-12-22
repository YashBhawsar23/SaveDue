import { registerOrganisationRoutes } from "./organisation-routes.js";
import {
  createResource,
  decodeResourceCursor,
  deleteResource,
  getResourceById,
  listResources,
  updateResource,
  type ResourceRecord,
} from "@saved-resources/database";
import {
  createResourceRequestSchema,
  errorResponseSchema,
  listResourcesQuerySchema,
  RESOURCE_DESCRIPTION_MAX_LENGTH,
  RESOURCE_TITLE_MAX_LENGTH,
  resourceConflictResponseSchema,
  resourceIdParamsSchema,
  resourceListResponseSchema,
  resourceResponseSchema,
  updateResourceRequestSchema,
  validateAndNormalizeResourceUrl,
  validateOptionalResourceText,
  type ResourceResponse,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Pool } from "pg";
import { z } from "zod";
import type { ApiConfig } from "./config.js";

export interface RegisterResourceRoutesOptions {
  config: ApiConfig;
  databasePool: Pool | undefined;
  requireVerifiedAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  enforceOriginCheck: (request: FastifyRequest, reply: FastifyReply) => Promise<boolean>;
  enforceRateLimit: (
    request: FastifyRequest,
    reply: FastifyReply,
    scope: string,
    identifier: string,
    rule: { windowSeconds: number; max: number },
  ) => Promise<boolean>;
}

/**
 * Projects a database resource record onto the safe public API response shape.
 * `title` and `description` strictly map to user-authored columns (`user_title`,
 * `user_description`). Stage 05 adds `categoryId`, sorted `tagIds`, `hasNote`,
 * and `note` (list responses strip `note` via `resourceListResponseSchema`).
 */
function toResourceResponse(record: ResourceRecord): ResourceResponse {
  return {
    categoryId: record.categoryId,
    tagIds: record.tagIds,
    hasNote: record.hasNote,
    note: record.note,
    id: record.id,
    originalUrl: record.originalUrl,
    normalisedUrl: record.normalisedUrl,
    title: record.userTitle,
    description: record.userDescription,
    isFavourite: record.isFavourite,
    status: record.status,
    processingStatus: record.processingStatus,
    archivedAt: record.archivedAt ? record.archivedAt.toISOString() : null,
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

const LOCK_CONTENTION_SQLSTATES = new Set(["55P03", "40P01"]);

function isLockContentionError(err: unknown): string | null {
  if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
    if (LOCK_CONTENTION_SQLSTATES.has(err.code)) {
      return err.code;
    }
  }
  return null;
}

function sendLockContentionReply(request: FastifyRequest, reply: FastifyReply, code: string) {
  request.log.warn(
    { requestId: request.id, event: "resource.lock_contention", sqlState: code },
    "Resource operation hit temporary lock contention",
  );
  reply.header("retry-after", "1");
  return reply.status(503).send({
    error: {
      code: "SERVICE_UNAVAILABLE",
      message: "Resource is temporarily busy. Please retry shortly.",
    },
    requestId: request.id,
  });
}

/**
 * Registers core resource management routes under `/api/resources` and delegates
 * Stage 05 organisation routes (`/api/categories`, `/api/tags`, `/api/resources/bulk`).
 *
 * Security invariants:
 * - Every route enforces `requireVerifiedAuth` (server-validated session + verified email).
 * - Every mutating route enforces `enforceOriginCheck` (Origin/Referer CSRF policy).
 * - Ownership is derived strictly from `request.authContext.userId` (never from payloads).
 * - Zero outbound network requests to saved URLs; zero raw URLs, titles, descriptions,
 *   private notes, or dictionary names logged.
 */
export function registerResourceRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions,
): void {
  const { config, databasePool, requireVerifiedAuth, enforceOriginCheck, enforceRateLimit } =
    options;
  registerOrganisationRoutes(app, options);
  const typed = app.withTypeProvider<ZodTypeProvider>();

  const readRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };
  const writeRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_WRITE_MAX,
  };

  typed.post(
    "/api/resources",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Resources"],
        summary: "Save a resource (save-first, URL-only supported, zero external fetching)",
        description:
          "Requires verified session cookie and trusted Origin/Referer. Stores original and conservatively normalised HTTP(S) URLs (<= 2048 UTF-8 bytes) plus optional user-authored title (<= 300 chars), description (<= 5000 chars), categoryId, tagIds (<= 20), and plain-text private note (<= 5000 code points / 20000 UTF-8 bytes). Enforces per-user uniqueness (including archived resources) and configurable save quota.",
        body: createResourceRequestSchema,
        response: {
          404: errorResponseSchema,
          201: resourceResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: resourceConflictResponseSchema,
          413: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:write", ctx.userId, writeRateRule))) {
        return;
      }

      const urlCheck = validateAndNormalizeResourceUrl(request.body.url);
      if (!urlCheck.valid) {
        return reply.status(400).send({
          error: { code: "VALIDATION_ERROR", message: urlCheck.error },
          requestId: request.id,
        });
      }

      const titleCheck =
        request.body.title !== undefined
          ? validateOptionalResourceText(request.body.title, RESOURCE_TITLE_MAX_LENGTH, {
              allowMultiline: false,
              fieldLabel: "Title",
            })
          : { valid: true as const, value: null };
      if (!titleCheck.valid) {
        return reply.status(400).send({
          error: { code: "VALIDATION_ERROR", message: titleCheck.error },
          requestId: request.id,
        });
      }

      const descCheck =
        request.body.description !== undefined
          ? validateOptionalResourceText(
              request.body.description,
              RESOURCE_DESCRIPTION_MAX_LENGTH,
              {
                allowMultiline: true,
                fieldLabel: "Description",
              },
            )
          : { valid: true as const, value: null };
      if (!descCheck.valid) {
        return reply.status(400).send({
          error: { code: "VALIDATION_ERROR", message: descCheck.error },
          requestId: request.id,
        });
      }

      let result: Awaited<ReturnType<typeof createResource>>;
      try {
        result = await createResource(databasePool!, ctx.userId, {
          originalUrl: urlCheck.originalUrl,
          normalisedUrl: urlCheck.normalisedUrl,
          userTitle: titleCheck.value,
          userDescription: descCheck.value,
          categoryId: request.body.categoryId,
          tagIds: request.body.tagIds,
          note: request.body.note,
          quotaPerUser: config.RESOURCE_QUOTA_PER_USER,
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContentionReply(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        if (result.reason === "account_missing") {
          return reply.status(401).send({
            error: { code: "UNAUTHORIZED", message: "Authentication required" },
            requestId: request.id,
          });
        }
        if (result.reason === "quota_exceeded") {
          request.log.info(
            { requestId: request.id, event: "resource.quota_exceeded" },
            "Resource operation rejected",
          );
          return reply.status(429).send({
            error: {
              code: "RESOURCE_QUOTA_EXCEEDED",
              message: "Account resource limit reached. Delete unused resources to save more.",
            },
            requestId: request.id,
          });
        }
        request.log.info(
          { requestId: request.id, event: "resource.duplicate_rejected" },
          "Resource operation rejected",
        );
        return reply.status(409).send({
          error: {
            code: "RESOURCE_DUPLICATE",
            message: "This resource URL is already saved in your library.",
            ...(result.existingResourceId ? { existingResourceId: result.existingResourceId } : {}),
          },
          requestId: request.id,
        });
      }

      request.log.info(
        { requestId: request.id, event: "resource.created" },
        "Resource operation completed",
      );
      return reply.status(201).send(toResourceResponse(result.resource));
    },
  );

  typed.get(
    "/api/resources",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Resources"],
        summary: "List owned resources (bounded keyset pagination, newest first)",
        description:
          "Returns resources owned by the authenticated user sorted by `created_at DESC, id DESC`. Default limit is 25; maximum limit is 100. Opaque keyset cursors never confer authorisation.",
        querystring: listResourcesQuerySchema,
        response: {
          200: resourceListResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", ctx.userId, readRateRule))) {
        return;
      }

      let decodedCursor = undefined;
      if (request.query.cursor !== undefined) {
        const parsed = decodeResourceCursor(request.query.cursor);
        if (!parsed) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid pagination cursor.",
            },
            requestId: request.id,
          });
        }
        decodedCursor = parsed;
      }

      const page = await listResources(databasePool!, ctx.userId, {
        limit: request.query.limit,
        ...(decodedCursor ? { cursor: decodedCursor } : {}),
      });

      return reply.status(200).send({
        items: page.items.map(toResourceResponse),
        nextCursor: page.nextCursor,
      });
    },
  );

  typed.get(
    "/api/resources/:resourceId",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Resources"],
        summary: "Retrieve a single owned resource",
        params: resourceIdParamsSchema,
        response: {
          200: resourceResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", ctx.userId, readRateRule))) {
        return;
      }

      const record = await getResourceById(databasePool!, ctx.userId, request.params.resourceId);
      if (!record) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }
      return reply.status(200).send(toResourceResponse(record));
    },
  );

  typed.patch(
    "/api/resources/:resourceId",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Resources"],
        summary: "Update supported user-authored fields, favourite state, or archive status",
        description:
          "Requires `expectedVersion` for optimistic concurrency control. Omitted fields remain unchanged; explicit `null` clears `title` or `description`. Null clears category or note. tagIds replaces all tags, including an empty array to clear. Repeated archive/restore requests with the current version are safe no-ops without incrementing `version`.",
        params: resourceIdParamsSchema,
        body: updateResourceRequestSchema,
        response: {
          200: resourceResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: resourceConflictResponseSchema,
          413: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:write", ctx.userId, writeRateRule))) {
        return;
      }

      const body = request.body;
      let originalUrl: string | undefined;
      let normalisedUrl: string | undefined;
      if (body.url !== undefined) {
        const urlCheck = validateAndNormalizeResourceUrl(body.url);
        if (!urlCheck.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: urlCheck.error },
            requestId: request.id,
          });
        }
        originalUrl = urlCheck.originalUrl;
        normalisedUrl = urlCheck.normalisedUrl;
      }

      let userTitle: string | null | undefined;
      if (body.title !== undefined) {
        const titleCheck = validateOptionalResourceText(body.title, RESOURCE_TITLE_MAX_LENGTH, {
          allowMultiline: false,
          fieldLabel: "Title",
        });
        if (!titleCheck.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: titleCheck.error },
            requestId: request.id,
          });
        }
        userTitle = titleCheck.value;
      }

      let userDescription: string | null | undefined;
      if (body.description !== undefined) {
        const descCheck = validateOptionalResourceText(
          body.description,
          RESOURCE_DESCRIPTION_MAX_LENGTH,
          { allowMultiline: true, fieldLabel: "Description" },
        );
        if (!descCheck.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: descCheck.error },
            requestId: request.id,
          });
        }
        userDescription = descCheck.value;
      }

      let result: Awaited<ReturnType<typeof updateResource>>;
      try {
        result = await updateResource(databasePool!, ctx.userId, request.params.resourceId, {
          categoryId: body.categoryId,
          tagIds: body.tagIds,
          note: body.note,
          expectedVersion: body.expectedVersion,
          ...(originalUrl !== undefined ? { originalUrl, normalisedUrl: normalisedUrl! } : {}),
          ...(userTitle !== undefined ? { userTitle } : {}),
          ...(userDescription !== undefined ? { userDescription } : {}),
          ...(body.isFavourite !== undefined ? { isFavourite: body.isFavourite } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContentionReply(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        if (result.reason === "not_found") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Resource not found" },
            requestId: request.id,
          });
        }
        if (result.reason === "version_conflict") {
          return reply.status(409).send({
            error: {
              code: "RESOURCE_VERSION_CONFLICT",
              message: "Resource was modified by another request. Reload and retry.",
            },
            requestId: request.id,
          });
        }
        return reply.status(409).send({
          error: {
            code: "RESOURCE_DUPLICATE",
            message: "This resource URL is already saved in your library.",
            ...(result.existingResourceId ? { existingResourceId: result.existingResourceId } : {}),
          },
          requestId: request.id,
        });
      }

      request.log.info(
        { requestId: request.id, event: "resource.updated" },
        "Resource operation completed",
      );
      return reply.status(200).send(toResourceResponse(result.resource));
    },
  );

  typed.delete(
    "/api/resources/:resourceId",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Resources"],
        summary: "Permanently delete an owned resource (idempotent 204)",
        description:
          "Returns empty HTTP 204 whether the resource was deleted, did not exist, or belongs to another user (never deletes another user's row or discloses existence).",
        params: resourceIdParamsSchema,
        response: {
          204: z.undefined().describe("Deleted or absent (idempotent, non-disclosing)"),
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:write", ctx.userId, writeRateRule))) {
        return;
      }

      let deleted: boolean;
      try {
        deleted = await deleteResource(databasePool!, ctx.userId, request.params.resourceId);
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContentionReply(request, reply, lockCode);
        throw err;
      }
      if (deleted) {
        request.log.info(
          { requestId: request.id, event: "resource.deleted" },
          "Resource operation completed",
        );
      }
      return reply.status(204).send();
    },
  );
}
