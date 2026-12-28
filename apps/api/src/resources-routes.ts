import { registerDashboardRoutes } from "./dashboard-routes.js";
import { registerOrganisationRoutes } from "./organisation-routes.js";
import { registerEnrichmentRoutes } from "./enrichment-routes.js";
import { registerNotificationRoutes } from "./notifications-routes.js";
import { registerReminderRoutes, toReminderResponse } from "./reminders-routes.js";
import {
  buildRateLimitKey,
  checkAndIncrementRateLimit,
  computeSearchContextFingerprint,
  createResource,
  decodeResourceCursor,
  deleteResource,
  getOrCreateUserPreferences,
  getResourceById,
  listRelatedResources,
  listResources,
  requestManualExtraction,
  updateResource,
  type ResourceRecord,
} from "@saved-resources/database";
import {
  createResourceRequestSchema,
  describeExtractionErrorCode,
  errorResponseSchema,
  evaluateExtractionUrlEligibility,
  EXTRACTION_LIMITS,
  listResourcesQuerySchema,
  relatedResourcesQuerySchema,
  relatedResourcesResponseSchema,
  localDateExclusiveEndToUtc,
  localDateMidnightToUtc,
  normalizeSearchQuery,
  reminderValidationErrorResponseSchema,
  requestExtractionBodySchema,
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
import type { ImmediateWakeupReason } from "./worker-dispatch.js";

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
  onImmediateWorkerWakeup?: (reason: ImmediateWakeupReason) => void;
}

function notifyImmediateWakeup(
  callback: RegisterResourceRoutesOptions["onImmediateWorkerWakeup"],
  reason: ImmediateWakeupReason,
): void {
  if (!callback) return;
  try {
    callback(reason);
  } catch {
    // Immediate wake-up is strictly best-effort; durable PostgreSQL jobs stay authoritative.
  }
}

/**
 * Projects a database resource record onto the safe public API response shape.
 * `title` and `description` strictly map to user-authored columns (`user_title`,
 * `user_description`). Stage 05 adds `categoryId`, sorted `tagIds`, `hasNote`,
 * and `note` (list responses strip `note` via `resourceListResponseSchema`).
 */
function toResourceResponse(record: ResourceRecord): ResourceResponse {
  const eligDefault = evaluateExtractionUrlEligibility(record.normalisedUrl, {
    allowQueryParams: false,
  });
  const requiresQueryConsent =
    !eligDefault.eligible &&
    eligDefault.requiresQueryConsent &&
    evaluateExtractionUrlEligibility(record.normalisedUrl, {
      allowQueryParams: true,
    }).eligible;
  const ext = record.extraction;
  const canRequestExtraction =
    (eligDefault.eligible || requiresQueryConsent) &&
    ext.status !== "queued" &&
    ext.status !== "processing";
  const hasQueryParams = ext.sourceHadQuery || eligDefault.hasQueryParams;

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
    progressStatus: record.progressStatus,
    reviewedAt: record.reviewedAt ? record.reviewedAt.toISOString() : null,
    completedAt: record.completedAt ? record.completedAt.toISOString() : null,
    processingStatus: record.processingStatus,
    archivedAt: record.archivedAt ? record.archivedAt.toISOString() : null,
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    activeReminder: record.activeReminder ? toReminderResponse(record.activeReminder) : null,
    extraction: {
      status: ext.status,
      errorCode: ext.errorCode,
      errorMessage: describeExtractionErrorCode(ext.errorCode),
      sourceHost: ext.sourceHost ?? eligDefault.hostname ?? null,
      hasQueryParams,
      requiresQueryConsent,
      canRequestExtraction,
      siteName: ext.siteName,
      wordCount: ext.wordCount,
      extractedAt: ext.extractedAt ? ext.extractedAt.toISOString() : null,
      updatedAt: ext.updatedAt ? ext.updatedAt.toISOString() : null,
      title: ext.extractedTitle,
      description: ext.extractedDescription,
      language: ext.language,
      readableText: ext.readableText,
      httpStatus: ext.httpStatus,
      requestedAt: ext.requestedAt ? ext.requestedAt.toISOString() : null,
      startedAt: ext.startedAt ? ext.startedAt.toISOString() : null,
    },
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
  registerEnrichmentRoutes(app, options);
  registerReminderRoutes(app, options);
  registerNotificationRoutes(app, options);
  registerDashboardRoutes(app, options);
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
          409: z.union([resourceConflictResponseSchema, reminderValidationErrorResponseSchema]),
          413: errorResponseSchema,
          422: reminderValidationErrorResponseSchema,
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

      let allowAutoEnqueue = true;
      const urlHasQuery = new URL(urlCheck.normalisedUrl).search.length > 1;
      if (databasePool && !urlHasQuery) {
        const autoRl = await checkAndIncrementRateLimit(
          databasePool,
          buildRateLimitKey("res:extract_auto", ctx.userId),
          extractRateRule,
        );
        allowAutoEnqueue = autoRl.allowed;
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
          allowAutoEnqueue,
          ...(request.body.reminder ? { reminder: request.body.reminder } : {}),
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
        if (result.reason === "timezone_changed") {
          return reply.status(409).send({
            error: {
              code: "TIMEZONE_CHANGED",
              message: `Your account timezone changed to ${result.accountTimezone}. Review the reminder date and time before saving.`,
              accountTimezone: result.accountTimezone,
            },
            requestId: request.id,
          });
        }
        if (result.reason === "invalid_schedule") {
          return reply.status(422).send({
            error: {
              code: result.code,
              message: result.message,
              ...(result.candidates ? { candidates: result.candidates } : {}),
            },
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
      if (result.resource.extraction.status === "queued") {
        notifyImmediateWakeup(options.onImmediateWorkerWakeup, "resource_created");
      }
      return reply.status(201).send(toResourceResponse(result.resource));
    },
  );

  typed.get(
    "/api/resources",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Resources"],
        summary: "Search, filter, sort, and paginate owned resources",
        description:
          "Returns resources owned by the authenticated user using native PostgreSQL full-text search ('simple' config across title, description, original/normalised URL, tags, and private notes), AND-combined filters, deterministic allowlisted sorting, and context-bound keyset pagination. Default limit is 25; maximum limit is 100. Private note bodies and search vectors are never returned in list summaries. Legacy v1 cursors are accepted only for unfiltered newest-first requests.",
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

      const query = request.query;

      // Normalise search text strictly without echoing raw search text in error messages.
      let normalizedQ = "";
      let searchTerms: string[] | undefined;
      let hasSearchableLexemes = true;
      if (query.q !== undefined) {
        const parsedQ = normalizeSearchQuery(query.q);
        if (!parsedQ.valid) {
          return reply.status(400).send({
            error: { code: "VALIDATION_ERROR", message: parsedQ.error },
            requestId: request.id,
          });
        }
        normalizedQ = parsedQ.normalized;
        if (normalizedQ.length > 0) {
          searchTerms = parsedQ.terms;
          hasSearchableLexemes = parsedQ.hasSearchableLexemes;
        }
      }

      // Resolve user's verified IANA timezone ONLY when date bounds are supplied.
      let timezone = "UTC";
      let savedFromUtc: Date | undefined;
      let savedToUtc: Date | undefined;
      if (query.savedFrom !== undefined || query.savedTo !== undefined) {
        const prefs = await getOrCreateUserPreferences(databasePool!, ctx.userId);
        timezone = prefs.timezone || "UTC";
        if (query.savedFrom !== undefined) {
          savedFromUtc = localDateMidnightToUtc(query.savedFrom, timezone);
        }
        if (query.savedTo !== undefined) {
          savedToUtc = localDateExclusiveEndToUtc(query.savedTo, timezone);
        }
      }

      const isDefaultUnfilteredNewest =
        query.sort === "newest" &&
        normalizedQ === "" &&
        query.categoryId === undefined &&
        (query.tagIds === undefined || query.tagIds.length === 0) &&
        query.status === undefined &&
        query.isFavourite === undefined &&
        query.processingStatus === undefined &&
        query.extractionStatus === undefined &&
        query.savedFrom === undefined &&
        query.savedTo === undefined;

      const fingerprint = computeSearchContextFingerprint({
        userId: ctx.userId,
        q: normalizedQ,
        categoryId: query.categoryId ?? null,
        tagIds: query.tagIds ?? [],
        status: query.status ?? null,
        isFavourite: query.isFavourite ?? null,
        processingStatus: query.processingStatus ?? null,
        extractionStatus: query.extractionStatus ?? null,
        savedFrom: query.savedFrom ?? null,
        savedTo: query.savedTo ?? null,
        timezone,
        sort: query.sort,
      });

      let decodedCursor = undefined;
      if (query.cursor !== undefined) {
        const parsed = decodeResourceCursor(query.cursor, {
          sort: query.sort,
          fingerprint,
          allowLegacyV1: isDefaultUnfilteredNewest,
        });
        if (!parsed) {
          return reply.status(400).send({
            error: {
              code: "INVALID_CURSOR",
              message: "Invalid or expired pagination cursor. Please reload the first page.",
            },
            requestId: request.id,
          });
        }
        decodedCursor = parsed;
      }

      let result: Awaited<ReturnType<typeof listResources>>;
      try {
        result = await listResources(databasePool!, ctx.userId, {
          limit: query.limit,
          sort: query.sort,
          fingerprint,
          ...(searchTerms !== undefined ? { searchTerms, hasSearchableLexemes } : {}),
          ...(query.categoryId !== undefined ? { categoryId: query.categoryId } : {}),
          ...(query.tagIds !== undefined && query.tagIds.length > 0
            ? { tagIds: query.tagIds }
            : {}),
          ...(query.status !== undefined ? { status: query.status } : {}),
          ...(query.isFavourite !== undefined ? { isFavourite: query.isFavourite } : {}),
          ...(query.processingStatus !== undefined
            ? { processingStatus: query.processingStatus }
            : {}),
          ...(query.extractionStatus !== undefined
            ? { extractionStatus: query.extractionStatus }
            : {}),
          ...(savedFromUtc !== undefined ? { savedFromUtc } : {}),
          ...(savedToUtc !== undefined ? { savedToUtc } : {}),
          ...(decodedCursor ? { cursor: decodedCursor } : {}),
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContentionReply(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CURSOR",
            message: "Invalid or expired pagination cursor. Please reload the first page.",
          },
          requestId: request.id,
        });
      }

      return reply.status(200).send({
        items: result.items.map(toResourceResponse),
        nextCursor: result.nextCursor,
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

  typed.get(
    "/api/resources/:resourceId/related",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Resources"],
        summary: "Retrieve deterministic related saved resources owned by the current user",
        description:
          "Scores active, non-source resources owned by the authenticated user using shared tags, category, site domain, and public keyword overlap (private notes and external AI are excluded).",
        params: resourceIdParamsSchema,
        querystring: relatedResourcesQuerySchema,
        response: {
          200: relatedResourcesResponseSchema,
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
      reply.header("cache-control", "no-store");
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", ctx.userId, readRateRule))) {
        return;
      }

      const result = await listRelatedResources(
        databasePool!,
        ctx.userId,
        request.params.resourceId,
        request.query.limit,
      );
      if (!result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }
      return reply.status(200).send(result);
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
          422: reminderValidationErrorResponseSchema,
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

      let allowAutoEnqueue = true;
      const patchHasQuery = normalisedUrl !== undefined && new URL(normalisedUrl).search.length > 1;
      if (originalUrl !== undefined && databasePool && !patchHasQuery) {
        const autoRl = await checkAndIncrementRateLimit(
          databasePool,
          buildRateLimitKey("res:extract_auto", ctx.userId),
          extractRateRule,
        );
        allowAutoEnqueue = autoRl.allowed;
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
          ...(body.progressStatus !== undefined ? { progressStatus: body.progressStatus } : {}),
          allowAutoEnqueue,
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
      if (result.extractionEnqueued === true) {
        notifyImmediateWakeup(options.onImmediateWorkerWakeup, "resource_url_changed");
      }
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

  const extractRateRule = {
    windowSeconds: EXTRACTION_LIMITS.USER_RATE_LIMIT_WINDOW_SECONDS,
    max: EXTRACTION_LIMITS.USER_RATE_LIMIT_MAX,
  };

  typed.post(
    "/api/resources/:resourceId/extraction",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Resources"],
        summary: "Request or retry asynchronous webpage extraction for an owned resource",
        description:
          "Enqueues a durable `resource.extract` job strictly for eligible public HTTP(S) URLs. Query-bearing URLs require explicit `allowQueryParams: true` owner confirmation. Recognisably sensitive auth/recovery/signed-access URLs are rejected. Never fetches webpages synchronously during the HTTP request.",
        params: resourceIdParamsSchema,
        body: requestExtractionBodySchema,
        response: {
          200: resourceResponseSchema,
          202: resourceResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
          422: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:extract", ctx.userId, extractRateRule))) {
        return;
      }

      let outcome: Awaited<ReturnType<typeof requestManualExtraction>>;
      try {
        outcome = await requestManualExtraction(databasePool!, {
          userId: ctx.userId,
          resourceId: request.params.resourceId,
          allowQueryParams: request.body.allowQueryParams === true,
          ...(request.body.expectedUrl !== undefined
            ? { expectedUrl: request.body.expectedUrl }
            : {}),
          ...(request.body.expectedVersion !== undefined
            ? { expectedVersion: request.body.expectedVersion }
            : {}),
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContentionReply(request, reply, lockCode);
        throw err;
      }

      if (!outcome.ok) {
        if (outcome.reason === "not_found") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Resource not found" },
            requestId: request.id,
          });
        }
        if (outcome.reason === "consent_mismatch") {
          return reply.status(409).send({
            error: { code: "EXTRACTION_URL_MISMATCH", message: outcome.message },
            requestId: request.id,
          });
        }
        if (outcome.reason === "ineligible") {
          return reply.status(422).send({
            error: { code: outcome.code, message: outcome.message },
            requestId: request.id,
          });
        }
        if (outcome.reason === "cooldown") {
          reply.header("retry-after", String(outcome.retryAfterSeconds));
          return reply.status(429).send({
            error: {
              code: "RETRY_COOLDOWN",
              message: `Please wait ${outcome.retryAfterSeconds} second(s) before retrying extraction for this link.`,
            },
            requestId: request.id,
          });
        }
        if (outcome.reason === "queue_full") {
          return reply.status(429).send({
            error: {
              code: "QUEUE_FULL",
              message: "Automatic extraction is busy right now. Please try again later.",
            },
            requestId: request.id,
          });
        }
        return reply.status(429).send({
          error: {
            code: "QUOTA_EXCEEDED",
            message:
              "You have reached your pending extraction limit. Wait for current links to finish.",
          },
          requestId: request.id,
        });
      }

      const refreshed = await getResourceById(databasePool!, ctx.userId, request.params.resourceId);
      if (!refreshed) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }

      request.log.info(
        { requestId: request.id, event: "resource.extraction_requested", outcome: outcome.outcome },
        "Extraction request processed",
      );
      if (outcome.outcome === "queued") {
        notifyImmediateWakeup(options.onImmediateWorkerWakeup, "extraction_requested");
      }
      return reply
        .status(outcome.outcome === "already_active" ? 200 : 202)
        .send(toResourceResponse(refreshed));
    },
  );
}
