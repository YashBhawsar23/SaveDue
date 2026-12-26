import {
  confirmEmailUnsubscribeToken,
  decodeNotificationCursor,
  getNotificationById,
  getNotificationPreferences,
  getUnreadNotificationCount,
  hashUnsubscribeToken,
  listNotifications,
  lookupEmailUnsubscribeToken,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
  type NotificationRecord,
} from "@saved-resources/database";
import {
  errorResponseSchema,
  isValidUnsubscribeTokenFormat,
  listNotificationsQuerySchema,
  markAllReadRequestSchema,
  markAllReadResponseSchema,
  notificationErrorResponseSchema,
  notificationIdParamSchema,
  notificationListResponseSchema,
  notificationPreferencesResponseSchema,
  singleNotificationResponseSchema,
  unreadCountResponseSchema,
  unsubscribeConfirmRequestSchema,
  unsubscribeConfirmResponseSchema,
  unsubscribeLookupResponseSchema,
  unsubscribeQuerySchema,
  updateNotificationPreferencesRequestSchema,
  type NotificationItemDto,
} from "@saved-resources/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { getTrustedClientIp } from "./auth-security.js";
import type { RegisterResourceRoutesOptions } from "./resources-routes.js";

function toNotificationDto(record: NotificationRecord): NotificationItemDto {
  return {
    id: record.id,
    resourceId: record.resourceId,
    reminderId: record.reminderId,
    kind: record.kind,
    title: record.title,
    dueAt: record.dueAt.toISOString(),
    scheduledTimezone: record.scheduledTimezone,
    reminderVersion: record.reminderVersion,
    resourceStatus: record.resourceStatus,
    readAt: record.readAt ? record.readAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
  };
}

function setNoStore(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
}

function isReminderEmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = (env.REMINDER_EMAIL_TRANSPORT ?? "disabled").trim().toLowerCase();
  return mode === "memory" || mode === "local-outbox" || mode === "brevo";
}

/**
 * Registers owner-scoped Stage 12 notification, preference, and confirmation-gated
 * unsubscribe endpoints. Follows exact Stage 11 auth, CSRF, rate-limit, and no-store invariants.
 */
export function registerNotificationRoutes(
  app: FastifyInstance,
  options: RegisterResourceRoutesOptions,
): void {
  const { config, databasePool, requireVerifiedAuth, enforceOriginCheck, enforceRateLimit } =
    options;
  const typed = app.withTypeProvider<ZodTypeProvider>();

  const readRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_READ_MAX,
  };
  const writeRule = {
    windowSeconds: config.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
    max: config.RESOURCE_RATE_LIMIT_WRITE_MAX,
  };

  // 1. List notifications (keyset pagination on created_at DESC, id DESC)
  typed.get(
    "/api/notifications",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "List in-app notifications for the authenticated user",
        querystring: listNotificationsQuerySchema,
        response: {
          200: notificationListResponseSchema,
          400: notificationErrorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:read", auth.userId, readRule))) return;

      const { view, limit, cursor } = request.query;
      let decodedCursor;
      if (cursor) {
        decodedCursor = decodeNotificationCursor(cursor, view);
        if (!decodedCursor) {
          return reply.status(400).send({
            error: {
              code: "INVALID_CURSOR",
              message: "Invalid or mismatched notification pagination cursor.",
            },
            requestId: request.id,
          });
        }
      }

      const result = await listNotifications(databasePool!, auth.userId, {
        view,
        limit,
        cursor: decodedCursor ?? undefined,
      });

      return reply.status(200).send({
        items: result.items.map(toNotificationDto),
        nextCursor: result.nextCursor,
        unreadCount: result.unreadCount,
        serverTime: result.serverTime.toISOString(),
      });
    },
  );

  // 2. Fast indexed unread count
  typed.get(
    "/api/notifications/unread-count",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Get unread notification count for the authenticated user",
        response: {
          200: unreadCountResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:read", auth.userId, readRule))) return;

      const result = await getUnreadNotificationCount(databasePool!, auth.userId);
      return reply.status(200).send({
        unreadCount: result.unreadCount,
        serverTime: result.serverTime.toISOString(),
      });
    },
  );

  // 3. Get notification preferences
  typed.get(
    "/api/notifications/preferences",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Get reminder notification preferences",
        response: {
          200: notificationPreferencesResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:read", auth.userId, readRule))) return;

      const prefs = await getNotificationPreferences(databasePool!, auth.userId);
      return reply.status(200).send({
        inAppRemindersEnabled: prefs.inAppRemindersEnabled,
        emailRemindersEnabled: prefs.emailRemindersEnabled,
        emailVerified: prefs.emailVerified,
        reminderEmailConfigured: isReminderEmailConfigured(),
        updatedAt: prefs.updatedAt.toISOString(),
      });
    },
  );

  // 4. Update notification preferences
  typed.patch(
    "/api/notifications/preferences",
    {
      preHandler: [enforceOriginCheck, requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Update reminder notification preferences",
        body: updateNotificationPreferencesRequestSchema,
        response: {
          200: notificationPreferencesResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:write", auth.userId, writeRule))) return;

      const prefs = await updateNotificationPreferences(databasePool!, auth.userId, request.body);
      return reply.status(200).send({
        inAppRemindersEnabled: prefs.inAppRemindersEnabled,
        emailRemindersEnabled: prefs.emailRemindersEnabled,
        emailVerified: prefs.emailVerified,
        reminderEmailConfigured: isReminderEmailConfigured(),
        updatedAt: prefs.updatedAt.toISOString(),
      });
    },
  );

  // 5. Public read-only unsubscribe token check (ZERO mutation — link scanners cannot unsubscribe!)
  typed.get(
    "/api/notifications/unsubscribe",
    {
      schema: {
        tags: ["Notifications"],
        summary: "Check reminder-email unsubscribe token status without mutating preferences",
        querystring: unsubscribeQuerySchema,
        response: {
          200: unsubscribeLookupResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const clientIp = getTrustedClientIp(request, config);
      if (!(await enforceRateLimit(request, reply, "notif:unsub_read", clientIp, readRule))) return;

      const rawToken = request.query.token;
      if (!isValidUnsubscribeTokenFormat(rawToken)) {
        return reply.status(200).send({ valid: false, reason: "invalid" });
      }
      const status = await lookupEmailUnsubscribeToken(
        databasePool!,
        hashUnsubscribeToken(rawToken),
      );
      if (status === "valid") {
        return reply.status(200).send({ valid: true });
      }
      return reply.status(200).send({ valid: false, reason: status });
    },
  );

  // 6. Public explicit POST unsubscribe confirmation (idempotent, zero enumeration, Origin-checked)
  typed.post(
    "/api/notifications/unsubscribe",
    {
      preHandler: [enforceOriginCheck],
      schema: {
        tags: ["Notifications"],
        summary: "Confirm unsubscribing from reminder emails using a scoped token",
        body: unsubscribeConfirmRequestSchema,
        response: {
          200: unsubscribeConfirmResponseSchema,
          400: notificationErrorResponseSchema,
          403: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const clientIp = getTrustedClientIp(request, config);
      if (!(await enforceRateLimit(request, reply, "notif:unsub_write", clientIp, writeRule))) {
        return;
      }

      const rawToken = request.body.token;
      if (!isValidUnsubscribeTokenFormat(rawToken)) {
        return reply.status(400).send({
          error: {
            code: "INVALID_UNSUBSCRIBE_TOKEN",
            message: "This unsubscribe link is invalid or has expired.",
          },
          requestId: request.id,
        });
      }
      const outcome = await confirmEmailUnsubscribeToken(
        databasePool!,
        hashUnsubscribeToken(rawToken),
      );
      if (outcome !== "unsubscribed") {
        return reply.status(400).send({
          error: {
            code: outcome === "expired" ? "EXPIRED_UNSUBSCRIBE_TOKEN" : "INVALID_UNSUBSCRIBE_TOKEN",
            message:
              outcome === "expired"
                ? "This unsubscribe link has expired. Sign in to manage notification preferences."
                : "This unsubscribe link is invalid or has been replaced.",
          },
          requestId: request.id,
        });
      }
      request.log.info(
        { requestId: request.id, event: "notification.email_unsubscribed_via_token" },
        "Reminder email unsubscribe confirmed",
      );
      return reply.status(200).send({ unsubscribed: true });
    },
  );

  // 7. Mark all unread notifications up to cutoff as read (must register BEFORE /:notificationId)
  typed.post(
    "/api/notifications/read-all",
    {
      preHandler: [enforceOriginCheck, requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Mark all unread notifications created at or before cutoffAt as read",
        body: markAllReadRequestSchema,
        response: {
          200: markAllReadResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:write", auth.userId, writeRule))) return;

      const cutoff = request.body.cutoffAt ? new Date(request.body.cutoffAt) : undefined;
      const result = await markAllNotificationsRead(databasePool!, auth.userId, cutoff);
      return reply.status(200).send({
        updatedCount: result.updatedCount,
        unreadCount: result.unreadCount,
        cutoffAt: result.cutoffAt.toISOString(),
      });
    },
  );

  // 8. Get single notification (non-disclosing 404 across accounts)
  typed.get(
    "/api/notifications/:notificationId",
    {
      preHandler: [requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Retrieve a single notification belonging to the authenticated user",
        params: notificationIdParamSchema,
        response: {
          200: singleNotificationResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: notificationErrorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:read", auth.userId, readRule))) return;

      const result = await getNotificationById(
        databasePool!,
        auth.userId,
        request.params.notificationId,
      );
      if (!result.found) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Notification not found." },
          requestId: request.id,
        });
      }
      return reply.status(200).send({
        notification: toNotificationDto(result.notification),
        unreadCount: result.unreadCount,
      });
    },
  );

  // 9. Mark single notification as read (idempotent, never mutates reminder)
  typed.post(
    "/api/notifications/:notificationId/read",
    {
      preHandler: [enforceOriginCheck, requireVerifiedAuth],
      schema: {
        tags: ["Notifications"],
        summary: "Mark an individual notification as read",
        params: notificationIdParamSchema,
        response: {
          200: singleNotificationResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: notificationErrorResponseSchema,
          409: errorResponseSchema,
          429: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      setNoStore(reply);
      const auth = request.authContext!;
      if (!(await enforceRateLimit(request, reply, "notif:write", auth.userId, writeRule))) return;

      const result = await markNotificationRead(
        databasePool!,
        auth.userId,
        request.params.notificationId,
      );
      if (!result.found) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Notification not found." },
          requestId: request.id,
        });
      }
      return reply.status(200).send({
        notification: toNotificationDto(result.notification),
        unreadCount: result.unreadCount,
      });
    },
  );
}
