import {
  getResourceEnrichment,
  getUserAiPreferences,
  requestResourceEnrichment,
  reviewEnrichmentSuggestion,
  updateUserAiPreferences,
  type EnrichmentDetailView,
} from "@saved-resources/database";
import {
  aiPreferencesResponseSchema,
  describeAiErrorCode,
  enrichmentDetailResponseSchema,
  errorResponseSchema,
  requestEnrichmentBodySchema,
  resourceIdParamsSchema,
  reviewSuggestionRequestSchema,
  updateAiPreferencesRequestSchema,
  type EnrichmentDetailResponse,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { RegisterResourceRoutesOptions } from "./resources-routes.js";

function toEnrichmentResponse(view: EnrichmentDetailView): EnrichmentDetailResponse {
  return {
    enrichmentId: view.enrichmentId,
    status: view.status,
    errorCode: view.errorCode,
    errorMessage: describeAiErrorCode(view.errorCode),
    canRequestEnrichment: view.canRequestEnrichment,
    serverAiAvailable: view.serverAiAvailable,
    userAiEnabled: view.userAiEnabled,
    extractionGeneration: view.extractionGeneration,
    provider: view.provider,
    model: view.model,
    promptVersion: view.promptVersion,
    schemaVersion: view.schemaVersion,
    isSynthetic: view.isSynthetic,
    suggestedTitle: view.suggestedTitle,
    summary: view.summary,
    purpose: view.purpose,
    purposeDetail: view.purposeDetail,
    categorySuggestions: view.categorySuggestions,
    tagSuggestions: view.tagSuggestions,
    nextActions: view.nextActions,
    deadlineCandidates: view.deadlineCandidates,
    uncertaintyNotes: view.uncertaintyNotes,
    titleReviewStatus: view.titleReviewStatus,
    descriptionReviewStatus: view.descriptionReviewStatus,
    requestedAt: view.requestedAt ? view.requestedAt.toISOString() : null,
    startedAt: view.startedAt ? view.startedAt.toISOString() : null,
    completedAt: view.completedAt ? view.completedAt.toISOString() : null,
    updatedAt: view.updatedAt ? view.updatedAt.toISOString() : null,
  };
}

function setNoStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
}

function isLockContentionError(err: unknown): "RESOURCE_BUSY" | "OPERATION_TIMEOUT" | null {
  const code = (err as { code?: string })?.code;
  if (code === "55P03") return "RESOURCE_BUSY";
  if (code === "57014") return "OPERATION_TIMEOUT";
  return null;
}

function sendLockContention(
  request: FastifyRequest,
  reply: FastifyReply,
  code: "RESOURCE_BUSY" | "OPERATION_TIMEOUT",
) {
  setNoStore(reply);
  return reply.status(code === "RESOURCE_BUSY" ? 409 : 503).send({
    error: {
      code,
      message:
        code === "RESOURCE_BUSY"
          ? "This link is currently being updated. Please try again."
          : "The operation timed out. Please try again.",
    },
    requestId: request.id,
  });
}

/**
 * Registers owner-facing Stage 10 AI enrichment & preference routes.
 *
 * Security invariants:
 * - Zero `AI_API_KEY` or provider SDK imports exist in `apps/api`.
 * - Zero outbound AI network requests occur inside HTTP request handlers.
 * - Every route enforces `requireVerifiedAuth`; mutating routes enforce `enforceOriginCheck`.
 * - Explicit `Cache-Control: no-store` applied to all responses (including `/api/ai/preferences`).
 * - Production defaults to `serverAiAvailable = false` unless explicitly configured.
 */
export function registerEnrichmentRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions & { serverAiAvailable?: boolean },
): void {
  const { config, databasePool, requireVerifiedAuth, enforceOriginCheck, enforceRateLimit } =
    options;
  const serverAiAvailable =
    options.serverAiAvailable ??
    (config.NODE_ENV === "production" || config.AI_ENRICHMENT_CONFIGURED
      ? config.AI_ENRICHMENT_ENABLED
      : process.env.AI_ENRICHMENT_ENABLED === "true");
  const typed = app.withTypeProvider<ZodTypeProvider>();

  const readRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };
  const writeRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_WRITE_MAX,
  };
  const enrichRateRule = {
    windowSeconds: 60,
    max: 10,
  };

  typed.get(
    "/api/ai/preferences",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["AI Enrichment"],
        summary: "Read optional AI enrichment consent preference",
        response: {
          200: aiPreferencesResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", ctx.userId, readRateRule))) return;

      const prefs = await getUserAiPreferences(databasePool!, ctx.userId);
      return reply.status(200).send({
        aiEnrichmentEnabled: prefs.aiEnrichmentEnabled,
        serverAiAvailable,
        updatedAt: prefs.updatedAt.toISOString(),
      });
    },
  );

  typed.patch(
    "/api/ai/preferences",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["AI Enrichment"],
        summary: "Enable or disable optional AI enrichment (disabling cancels pending queued jobs)",
        body: updateAiPreferencesRequestSchema,
        response: {
          200: aiPreferencesResponseSchema.extend({ cancelledJobs: z.number().int().min(0) }),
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
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:write", ctx.userId, writeRateRule))) return;

      const updated = await updateUserAiPreferences(
        databasePool!,
        ctx.userId,
        request.body.aiEnrichmentEnabled,
      );
      request.log.info(
        {
          requestId: request.id,
          event: updated.preferences.aiEnrichmentEnabled
            ? "ai.consent_enabled"
            : "ai.consent_disabled",
          cancelledJobs: updated.cancelledJobs,
        },
        "AI preference updated",
      );
      return reply.status(200).send({
        aiEnrichmentEnabled: updated.preferences.aiEnrichmentEnabled,
        serverAiAvailable,
        updatedAt: updated.preferences.updatedAt.toISOString(),
        cancelledJobs: updated.cancelledJobs,
      });
    },
  );

  typed.get(
    "/api/resources/:resourceId/enrichment",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["AI Enrichment"],
        summary: "Read AI enrichment status, provenance, and suggestions for an owned resource",
        params: resourceIdParamsSchema,
        response: {
          200: enrichmentDetailResponseSchema,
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
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:read", ctx.userId, readRateRule))) return;

      const view = await getResourceEnrichment(
        databasePool!,
        ctx.userId,
        request.params.resourceId,
        { serverAiAvailable },
      );
      if (!view) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }
      return reply.status(200).send(toEnrichmentResponse(view));
    },
  );

  typed.post(
    "/api/resources/:resourceId/enrichment",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["AI Enrichment"],
        summary: "Queue asynchronous AI enrichment for an owned extracted resource",
        params: resourceIdParamsSchema,
        body: requestEnrichmentBodySchema,
        response: {
          202: enrichmentDetailResponseSchema,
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
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:enrich", ctx.userId, enrichRateRule))) {
        return;
      }

      let outcome: Awaited<ReturnType<typeof requestResourceEnrichment>>;
      try {
        outcome = await requestResourceEnrichment(databasePool!, {
          userId: ctx.userId,
          resourceId: request.params.resourceId,
          serverAiAvailable,
          ...(request.body.expectedExtractionGeneration !== undefined
            ? { expectedExtractionGeneration: request.body.expectedExtractionGeneration }
            : {}),
          ...(request.body.expectedVersion !== undefined
            ? { expectedVersion: request.body.expectedVersion }
            : {}),
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContention(request, reply, lockCode);
        throw err;
      }

      if (!outcome.ok) {
        if (outcome.reason === "not_found") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Resource not found" },
            requestId: request.id,
          });
        }
        if (outcome.reason === "disabled") {
          return reply.status(422).send({
            error: { code: "AI_DISABLED", message: "AI enrichment is disabled on this server." },
            requestId: request.id,
          });
        }
        if (outcome.reason === "consent_required") {
          return reply.status(422).send({
            error: {
              code: "AI_CONSENT_REQUIRED",
              message: "Enable optional AI enrichment in Account settings first.",
            },
            requestId: request.id,
          });
        }
        if (outcome.reason === "extraction_not_ready" || outcome.reason === "extraction_empty") {
          return reply.status(422).send({
            error: {
              code:
                outcome.reason === "extraction_empty" ? "EXTRACTION_EMPTY" : "EXTRACTION_NOT_READY",
              message:
                outcome.reason === "extraction_empty"
                  ? "Not enough readable webpage text was extracted for AI enrichment."
                  : "Wait for webpage extraction to finish before requesting AI enrichment.",
            },
            requestId: request.id,
          });
        }
        if (outcome.reason === "stale_version") {
          return reply.status(409).send({
            error: { code: "STALE_GENERATION", message: outcome.message },
            requestId: request.id,
          });
        }
        if (outcome.reason === "cooldown") {
          reply.header("retry-after", String(outcome.retryAfterSeconds));
          return reply.status(429).send({
            error: {
              code: "RETRY_COOLDOWN",
              message: `Please wait ${outcome.retryAfterSeconds} second(s) before retrying AI enrichment.`,
            },
            requestId: request.id,
          });
        }
        return reply.status(429).send({
          error: {
            code: outcome.reason === "queue_full" ? "QUEUE_FULL" : "QUOTA_EXCEEDED",
            message:
              outcome.reason === "queue_full"
                ? "The AI enrichment queue is temporarily full. Your link remains saved safely."
                : "Too many pending AI enrichment requests. Wait for current jobs to finish.",
          },
          requestId: request.id,
        });
      }

      const view = await getResourceEnrichment(
        databasePool!,
        ctx.userId,
        request.params.resourceId,
        { serverAiAvailable },
      );
      if (!view) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }
      if (outcome.outcome === "queued" && options.onImmediateWorkerWakeup) {
        try {
          options.onImmediateWorkerWakeup("enrichment_requested");
        } catch {
          // Best-effort wake-up only.
        }
      }
      return reply.status(202).send(toEnrichmentResponse(view));
    },
  );

  typed.post(
    "/api/resources/:resourceId/enrichment/suggestions",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["AI Enrichment"],
        summary: "Explicitly accept, reject, or review an AI suggestion (optimistic concurrency)",
        params: resourceIdParamsSchema,
        body: reviewSuggestionRequestSchema,
        response: {
          200: enrichmentDetailResponseSchema.extend({
            appliedVersion: z.number().int().min(1).optional(),
          }),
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
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "res:write", ctx.userId, writeRateRule))) return;

      let outcome: Awaited<ReturnType<typeof reviewEnrichmentSuggestion>>;
      try {
        outcome = await reviewEnrichmentSuggestion(
          databasePool!,
          ctx.userId,
          request.params.resourceId,
          request.body,
          {
            categoryQuotaPerUser: config.CATEGORY_QUOTA_PER_USER,
            tagQuotaPerUser: config.TAG_QUOTA_PER_USER,
          },
        );
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContention(request, reply, lockCode);
        throw err;
      }

      if (!outcome.ok) {
        if (outcome.reason === "not_found") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Resource not found" },
            requestId: request.id,
          });
        }
        if (outcome.reason === "stale_enrichment" || outcome.reason === "version_conflict") {
          return reply.status(409).send({
            error: {
              code:
                outcome.reason === "version_conflict"
                  ? "RESOURCE_VERSION_CONFLICT"
                  : "STALE_GENERATION",
              message: outcome.message,
            },
            requestId: request.id,
          });
        }
        return reply.status(outcome.reason === "invalid_suggestion" ? 422 : 429).send({
          error: {
            code: outcome.reason.toUpperCase(),
            message: outcome.message,
          },
          requestId: request.id,
        });
      }

      const view = await getResourceEnrichment(
        databasePool!,
        ctx.userId,
        request.params.resourceId,
        { serverAiAvailable },
      );
      if (!view) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found" },
          requestId: request.id,
        });
      }
      return reply.status(200).send({
        ...toEnrichmentResponse(view),
        ...(outcome.appliedVersion !== undefined ? { appliedVersion: outcome.appliedVersion } : {}),
      });
    },
  );
}
