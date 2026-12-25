import type {
  NotificationItemDto,
  NotificationListResponse,
  NotificationPreferencesDto,
  NotificationView,
} from "@saved-resources/shared";
import { requestJson, type ApiResult } from "../api.js";

export type {
  NotificationItemDto,
  NotificationListResponse,
  NotificationPreferencesDto,
  NotificationView,
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNotificationItem(v: unknown): v is NotificationItemDto {
  return (
    isObject(v) &&
    typeof v.id === "string" &&
    typeof v.resourceId === "string" &&
    typeof v.reminderId === "string" &&
    v.kind === "reminder_due" &&
    typeof v.title === "string" &&
    typeof v.dueAt === "string" &&
    typeof v.scheduledTimezone === "string" &&
    typeof v.reminderVersion === "number" &&
    (v.resourceStatus === "active" || v.resourceStatus === "archived") &&
    (v.readAt === null || typeof v.readAt === "string") &&
    typeof v.createdAt === "string"
  );
}

function isNotificationList(v: unknown): v is NotificationListResponse {
  return (
    isObject(v) &&
    Array.isArray(v.items) &&
    v.items.every(isNotificationItem) &&
    (v.nextCursor === null || typeof v.nextCursor === "string") &&
    typeof v.unreadCount === "number" &&
    typeof v.serverTime === "string"
  );
}

function isUnreadCount(v: unknown): v is { unreadCount: number; serverTime: string } {
  return isObject(v) && typeof v.unreadCount === "number" && typeof v.serverTime === "string";
}

function isSingleNotification(
  v: unknown,
): v is { notification: NotificationItemDto; unreadCount: number } {
  return isObject(v) && isNotificationItem(v.notification) && typeof v.unreadCount === "number";
}

function isMarkAllRead(
  v: unknown,
): v is { updatedCount: number; unreadCount: number; cutoffAt: string } {
  return (
    isObject(v) &&
    typeof v.updatedCount === "number" &&
    typeof v.unreadCount === "number" &&
    typeof v.cutoffAt === "string"
  );
}

function isPreferences(v: unknown): v is NotificationPreferencesDto {
  return (
    isObject(v) &&
    typeof v.inAppRemindersEnabled === "boolean" &&
    typeof v.emailRemindersEnabled === "boolean" &&
    typeof v.emailVerified === "boolean" &&
    typeof v.reminderEmailConfigured === "boolean" &&
    typeof v.updatedAt === "string"
  );
}

function isUnsubscribeLookup(
  v: unknown,
): v is { valid: true } | { valid: false; reason: "invalid" | "expired" } {
  if (!isObject(v)) return false;
  if (v.valid === true) return true;
  return v.valid === false && (v.reason === "invalid" || v.reason === "expired");
}

function isUnsubscribeConfirm(v: unknown): v is { unsubscribed: true } {
  return isObject(v) && v.unsubscribed === true;
}

export const notificationsApi = {
  list(
    params: { view: NotificationView; limit?: number; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<ApiResult<NotificationListResponse>> {
    const search = new URLSearchParams({ view: params.view });
    if (params.limit) search.set("limit", String(params.limit));
    if (params.cursor) search.set("cursor", params.cursor);
    return requestJson(`/api/notifications?${search.toString()}`, {
      method: "GET",
      ...(signal ? { signal } : {}),
      validate: isNotificationList,
    });
  },

  unreadCount(
    signal?: AbortSignal,
  ): Promise<ApiResult<{ unreadCount: number; serverTime: string }>> {
    return requestJson("/api/notifications/unread-count", {
      method: "GET",
      ...(signal ? { signal } : {}),
      validate: isUnreadCount,
    });
  },

  markRead(
    notificationId: string,
  ): Promise<ApiResult<{ notification: NotificationItemDto; unreadCount: number }>> {
    return requestJson(`/api/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: "POST",
      validate: isSingleNotification,
    });
  },

  markAllRead(
    cutoffAt?: string,
  ): Promise<ApiResult<{ updatedCount: number; unreadCount: number; cutoffAt: string }>> {
    return requestJson("/api/notifications/read-all", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cutoffAt ? { cutoffAt } : {}),
      validate: isMarkAllRead,
    });
  },

  getPreferences(signal?: AbortSignal): Promise<ApiResult<NotificationPreferencesDto>> {
    return requestJson("/api/notifications/preferences", {
      method: "GET",
      ...(signal ? { signal } : {}),
      validate: isPreferences,
    });
  },

  updatePreferences(payload: {
    inAppRemindersEnabled?: boolean;
    emailRemindersEnabled?: boolean;
  }): Promise<ApiResult<NotificationPreferencesDto>> {
    return requestJson("/api/notifications/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      validate: isPreferences,
    });
  },

  lookupUnsubscribe(
    token: string,
    signal?: AbortSignal,
  ): Promise<ApiResult<{ valid: true } | { valid: false; reason: "invalid" | "expired" }>> {
    return requestJson(`/api/notifications/unsubscribe?token=${encodeURIComponent(token)}`, {
      method: "GET",
      expectedContext: null,
      ...(signal ? { signal } : {}),
      validate: isUnsubscribeLookup,
    });
  },

  confirmUnsubscribe(token: string): Promise<ApiResult<{ unsubscribed: true }>> {
    return requestJson("/api/notifications/unsubscribe", {
      method: "POST",
      expectedContext: null,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      validate: isUnsubscribeConfirm,
    });
  },
};
