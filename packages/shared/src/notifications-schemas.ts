import { z } from "zod";
import { NOTIFICATION_LIMITS, NOTIFICATION_VIEWS } from "./notifications.js";

export const notificationIdParamSchema = z
  .object({
    notificationId: z.string().uuid(),
  })
  .strict();

export const listNotificationsQuerySchema = z
  .object({
    view: z.enum(NOTIFICATION_VIEWS).default("all"),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(NOTIFICATION_LIMITS.MAX_PAGE_SIZE)
      .default(NOTIFICATION_LIMITS.DEFAULT_PAGE_SIZE),
    cursor: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export const notificationItemSchema = z.object({
  id: z.string().uuid(),
  resourceId: z.string().uuid(),
  reminderId: z.string().uuid(),
  kind: z.literal("reminder_due"),
  title: z.string().min(1).max(NOTIFICATION_LIMITS.MAX_TITLE_LENGTH),
  dueAt: z.string().datetime(),
  scheduledTimezone: z.string().min(1).max(64),
  reminderVersion: z.number().int().min(1),
  resourceStatus: z.enum(["active", "archived"]),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type NotificationItemDto = z.infer<typeof notificationItemSchema>;

export const notificationListResponseSchema = z.object({
  items: z.array(notificationItemSchema),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().min(0),
  serverTime: z.string().datetime(),
});
export type NotificationListResponse = z.infer<typeof notificationListResponseSchema>;

export const unreadCountResponseSchema = z.object({
  unreadCount: z.number().int().min(0),
  serverTime: z.string().datetime(),
});

export const singleNotificationResponseSchema = z.object({
  notification: notificationItemSchema,
  unreadCount: z.number().int().min(0),
});

export const markAllReadRequestSchema = z
  .object({
    cutoffAt: z.string().datetime().optional(),
  })
  .strict();

export const markAllReadResponseSchema = z.object({
  updatedCount: z.number().int().min(0),
  unreadCount: z.number().int().min(0),
  cutoffAt: z.string().datetime(),
});

export const notificationPreferencesResponseSchema = z.object({
  inAppRemindersEnabled: z.boolean(),
  emailRemindersEnabled: z.boolean(),
  emailVerified: z.boolean(),
  reminderEmailConfigured: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type NotificationPreferencesDto = z.infer<typeof notificationPreferencesResponseSchema>;

export const updateNotificationPreferencesRequestSchema = z
  .object({
    inAppRemindersEnabled: z.boolean().optional(),
    emailRemindersEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) => data.inAppRemindersEnabled !== undefined || data.emailRemindersEnabled !== undefined,
    { message: "Provide at least one preference to update." },
  );

export const unsubscribeQuerySchema = z
  .object({
    token: z.string().trim().min(1).max(200),
  })
  .strict();

export const unsubscribeLookupResponseSchema = z.discriminatedUnion("valid", [
  z.object({ valid: z.literal(true) }),
  z.object({ valid: z.literal(false), reason: z.enum(["invalid", "expired"]) }),
]);

export const unsubscribeConfirmRequestSchema = z
  .object({
    token: z.string().trim().min(1).max(200),
  })
  .strict();

export const unsubscribeConfirmResponseSchema = z.object({
  unsubscribed: z.literal(true),
});

export const notificationErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
  requestId: z.string().min(1),
});

export const notificationJobPayloadSchema = z
  .object({
    reminderId: z.string().uuid(),
    reminderVersion: z.number().int().min(1),
    dueAtEpochMs: z.number().int().positive(),
    channel: z.enum(["in_app", "email"]),
    deliveryId: z.string().uuid(),
  })
  .strict();
export type NotificationJobPayload = z.infer<typeof notificationJobPayloadSchema>;
