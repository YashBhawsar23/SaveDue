import {
  createReminderForResource,
  decodeReminderCursor,
  getActiveReminderForResource,
  listReminders,
  rescheduleReminder,
  snoozeReminder,
  transitionReminderTerminal,
  type ReminderMutationError,
  type ReminderRecord,
} from "@saved-resources/database";
import {
  createReminderRequestSchema,
  errorResponseSchema,
  listRemindersQuerySchema,
  reminderActionRequestSchema,
  reminderListResponseSchema,
  reminderValidationErrorResponseSchema,
  resourceIdParamsSchema,
  resourceReminderResponseSchema,
  snoozeReminderRequestSchema,
  updateReminderRequestSchema,
  type ReminderResponse,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { RegisterResourceRoutesOptions } from "./resources-routes.js";

export function toReminderResponse(record: ReminderRecord): ReminderResponse {
  return {
    id: record.id,
    resourceId: record.resourceId,
    dueAt: record.dueAt.toISOString(),
    scheduledTimezone: record.scheduledTimezone,
    status: record.status,
    isOverdue: record.isOverdue,
    version: record.version,
    source: record.source,
    sourceEnrichmentId: record.sourceEnrichmentId,
    sourceExtractionGeneration: record.sourceExtractionGeneration,
    sourceDeadlineIndex: record.sourceDeadlineIndex,
    sourceDeadlineDecision: record.sourceDeadlineDecision,
    sourceDeadlineDateIso: record.sourceDeadlineDateIso,
    sourceDeadlineLabel: record.sourceDeadlineLabel,
    completedAt: record.completedAt ? record.completedAt.toISOString() : null,
    cancelledAt: record.cancelledAt ? record.cancelledAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function setNoStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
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

function sendLockContention(request: FastifyRequest, reply: FastifyReply, sqlState: string) {
  setNoStore(reply);
  request.log.warn(
    { requestId: request.id, event: "reminder.lock_contention", sqlState },
    "Reminder operation hit temporary lock contention",
  );
  reply.header("retry-after", "1");
  return reply.status(503).send({
    error: {
      code: "SERVICE_UNAVAILABLE",
      message: "Reminder is temporarily busy. Please retry shortly.",
    },
    requestId: request.id,
  });
}

function sendReminderError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: ReminderMutationError,
) {
  setNoStore(reply);
  switch (err.reason) {
    case "not_found":
      return reply.status(404).send({
        error: { code: "NOT_FOUND", message: "Resource or reminder not found." },
        requestId: request.id,
      });
    case "resource_archived":
      return reply.status(409).send({
        error: {
          code: "RESOURCE_ARCHIVED",
          message: "Restore this archived link before scheduling a reminder.",
        },
        requestId: request.id,
      });
    case "already_exists":
      return reply.status(409).send({
        error: {
          code: "REMINDER_ALREADY_EXISTS",
          message: "This link already has an active reminder. Edit or snooze it instead.",
        },
        requestId: request.id,
      });
    case "already_terminal":
      return reply.status(409).send({
        error: {
          code: "REMINDER_TERMINAL",
          message: `This reminder is already ${err.status} and cannot be modified.`,
        },
        requestId: request.id,
      });
    case "version_conflict":
      return reply.status(409).send({
        error: {
          code: "REMINDER_VERSION_CONFLICT",
          message: "This reminder was updated elsewhere. Reload and try again.",
        },
        requestId: request.id,
      });
    case "timezone_changed":
      return reply.status(409).send({
        error: {
          code: "TIMEZONE_CHANGED",
          message: `Your account timezone changed to ${err.accountTimezone}. Review the date and time before saving.`,
          accountTimezone: err.accountTimezone,
        },
        requestId: request.id,
      });
    case "stale_ai_deadline":
      return reply.status(409).send({
        error: {
          code: "STALE_AI_DEADLINE",
          message: err.message,
        },
        requestId: request.id,
      });
    case "invalid_ai_provenance":
      return reply.status(422).send({
        error: {
          code: "INVALID_AI_PROVENANCE",
          message: err.message,
        },
        requestId: request.id,
      });
    case "invalid_schedule":
      return reply.status(422).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.candidates ? { candidates: err.candidates } : {}),
        },
        requestId: request.id,
      });
  }
}

/**
 * Registers owner-scoped Stage 11 reminder endpoints.
 *
 * Security invariants:
 * - Every route requires verified session authentication (`requireVerifiedAuth`).
 * - Every mutation enforces Origin/Referer CSRF check (`enforceOriginCheck`) and rate limiting.
 * - All responses return `Cache-Control: no-store`.
 * - Unknown or cross-account resource/reminder IDs return uniform 404 responses.
 * - Never sends email or invokes AI providers.
 */
export function registerReminderRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions,
): void {
  const { config, databasePool, requireVerifiedAuth, enforceOriginCheck, enforceRateLimit } =
    options;
  const typed = app.withTypeProvider<ZodTypeProvider>();

  const readRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };
  const writeRateRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_WRITE_MAX,
  };

  typed.get(
    "/api/reminders",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Reminders"],
        summary: "List upcoming or overdue scheduled reminders (owner-scoped, paginated)",
        querystring: listRemindersQuerySchema,
        response: {
          200: reminderListResponseSchema,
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
      if (!(await enforceRateLimit(request, reply, "rem:read", ctx.userId, readRateRule))) return;

      const cursor = request.query.cursor
        ? decodeReminderCursor(request.query.cursor, request.query.view)
        : undefined;
      if (request.query.cursor && !cursor) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CURSOR",
            message: "Invalid or expired pagination cursor. Please reload the first page.",
          },
          requestId: request.id,
        });
      }

      const page = await listReminders(databasePool!, ctx.userId, {
        view: request.query.view,
        limit: request.query.limit,
        ...(cursor ? { cursor } : {}),
      });

      return reply.status(200).send({
        view: request.query.view,
        accountTimezone: page.accountTimezone,
        serverTime: page.serverTime.toISOString(),
        items: page.items.map((item) => ({
          ...toReminderResponse(item),
          resource: item.resource,
        })),
        nextCursor: page.nextCursor,
      });
    },
  );

  typed.get(
    "/api/resources/:resourceId/reminder",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Reminders"],
        summary: "Retrieve the active reminder for an owned resource",
        params: resourceIdParamsSchema,
        response: {
          200: resourceReminderResponseSchema,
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
      if (!(await enforceRateLimit(request, reply, "rem:read", ctx.userId, readRateRule))) return;

      const res = await getActiveReminderForResource(
        databasePool!,
        ctx.userId,
        request.params.resourceId,
      );
      if (!res.found) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found." },
          requestId: request.id,
        });
      }
      return reply.status(200).send({
        reminder: res.reminder ? toReminderResponse(res.reminder) : null,
        accountTimezone: res.accountTimezone,
      });
    },
  );

  typed.post(
    "/api/resources/:resourceId/reminder",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Reminders"],
        summary: "Schedule a one-time revisit reminder for an owned resource",
        params: resourceIdParamsSchema,
        body: createReminderRequestSchema,
        response: {
          201: resourceReminderResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: reminderValidationErrorResponseSchema,
          422: reminderValidationErrorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "rem:write", ctx.userId, writeRateRule))) return;

      let result: Awaited<ReturnType<typeof createReminderForResource>>;
      try {
        result = await createReminderForResource(
          databasePool!,
          ctx.userId,
          request.params.resourceId,
          request.body,
        );
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContention(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        return sendReminderError(request, reply, result);
      }

      request.log.info(
        {
          requestId: request.id,
          event: "reminder.created",
          source: result.reminder.source,
        },
        "Reminder created",
      );
      return reply.status(201).send({
        reminder: toReminderResponse(result.reminder),
        accountTimezone: result.accountTimezone,
      });
    },
  );

  typed.patch(
    "/api/resources/:resourceId/reminder",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Reminders"],
        summary: "Edit or reschedule an active reminder (optimistic concurrency)",
        params: resourceIdParamsSchema,
        body: updateReminderRequestSchema,
        response: {
          200: resourceReminderResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: reminderValidationErrorResponseSchema,
          422: reminderValidationErrorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "rem:write", ctx.userId, writeRateRule))) return;

      let result: Awaited<ReturnType<typeof rescheduleReminder>>;
      try {
        result = await rescheduleReminder(databasePool!, ctx.userId, request.params.resourceId, {
          reminderId: request.body.reminderId,
          expectedVersion: request.body.expectedVersion,
          localDate: request.body.localDate,
          localTime: request.body.localTime,
          expectedTimezone: request.body.expectedTimezone,
          disambiguation: request.body.disambiguation,
          expectedOffsetMinutes: request.body.expectedOffsetMinutes,
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContention(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        return sendReminderError(request, reply, result);
      }

      request.log.info(
        { requestId: request.id, event: "reminder.rescheduled" },
        "Reminder rescheduled",
      );
      return reply.status(200).send({
        reminder: toReminderResponse(result.reminder),
        accountTimezone: result.accountTimezone,
      });
    },
  );

  typed.post(
    "/api/resources/:resourceId/reminder/snooze",
    {
      preHandler: [
        async (request, reply) => {
          if (!(await enforceOriginCheck(request, reply))) return;
        },
        requireVerifiedAuth,
      ],
      schema: {
        tags: ["Reminders"],
        summary: "Snooze an active reminder (15m, 1h, tomorrow, or custom)",
        params: resourceIdParamsSchema,
        body: snoozeReminderRequestSchema,
        response: {
          200: resourceReminderResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: reminderValidationErrorResponseSchema,
          422: reminderValidationErrorResponseSchema,
          429: errorResponseSchema,
          500: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const ctx = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "rem:write", ctx.userId, writeRateRule))) return;

      let result: Awaited<ReturnType<typeof snoozeReminder>>;
      try {
        result = await snoozeReminder(databasePool!, ctx.userId, request.params.resourceId, {
          reminderId: request.body.reminderId,
          expectedVersion: request.body.expectedVersion,
          mode: request.body.mode,
          localDate: request.body.localDate,
          localTime: request.body.localTime,
          expectedTimezone: request.body.expectedTimezone,
          disambiguation: request.body.disambiguation,
          expectedOffsetMinutes: request.body.expectedOffsetMinutes,
        });
      } catch (err) {
        const lockCode = isLockContentionError(err);
        if (lockCode) return sendLockContention(request, reply, lockCode);
        throw err;
      }

      if (!result.ok) {
        return sendReminderError(request, reply, result);
      }

      request.log.info(
        { requestId: request.id, event: "reminder.snoozed", mode: request.body.mode },
        "Reminder snoozed",
      );
      return reply.status(200).send({
        reminder: toReminderResponse(result.reminder),
        accountTimezone: result.accountTimezone,
      });
    },
  );

  for (const [suffix, targetStatus] of [
    ["complete", "completed"],
    ["cancel", "cancelled"],
  ] as const) {
    typed.post(
      `/api/resources/:resourceId/reminder/${suffix}`,
      {
        preHandler: [
          async (request, reply) => {
            if (!(await enforceOriginCheck(request, reply))) return;
          },
          requireVerifiedAuth,
        ],
        schema: {
          tags: ["Reminders"],
          summary:
            targetStatus === "completed"
              ? "Mark an active reminder as completed"
              : "Cancel an active reminder",
          params: resourceIdParamsSchema,
          body: reminderActionRequestSchema,
          response: {
            200: resourceReminderResponseSchema,
            400: errorResponseSchema,
            401: errorResponseSchema,
            403: errorResponseSchema,
            404: errorResponseSchema,
            409: reminderValidationErrorResponseSchema,
            429: errorResponseSchema,
            500: errorResponseSchema,
            503: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        setNoStore(reply);
        const ctx = request.authContext!;
        if (!(await enforceRateLimit(request, reply, "rem:write", ctx.userId, writeRateRule))) {
          return;
        }

        let result: Awaited<ReturnType<typeof transitionReminderTerminal>>;
        try {
          result = await transitionReminderTerminal(
            databasePool!,
            ctx.userId,
            request.params.resourceId,
            {
              reminderId: request.body.reminderId,
              expectedVersion: request.body.expectedVersion,
              targetStatus,
            },
          );
        } catch (err) {
          const lockCode = isLockContentionError(err);
          if (lockCode) return sendLockContention(request, reply, lockCode);
          throw err;
        }

        if (!result.ok) {
          return sendReminderError(request, reply, result);
        }

        request.log.info(
          { requestId: request.id, event: `reminder.${targetStatus}` },
          "Reminder transitioned",
        );
        return reply.status(200).send({
          reminder: toReminderResponse(result.reminder),
          accountTimezone: result.accountTimezone,
        });
      },
    );
  }
}
