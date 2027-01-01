import { z } from "zod";
import { enrichmentStatusSchema } from "./enrichment-schemas.js";
import { extractionStatusSchema } from "./extraction-schemas.js";
import { NOTIFICATION_LIMITS } from "./notifications.js";
import { CATEGORY_NAME_MAX, countCodePoints } from "./organisation-validation.js";
import { resourceProgressStatusSchema } from "./reminders-schemas.js";
import { RESOURCE_TITLE_MAX_LENGTH } from "./resource-url.js";

export const DASHBOARD_PREVIEW_LIMIT = 5 as const;

function codePointMaxString(max: number) {
  return z
    .string()
    .refine(
      (s) => s.length <= max * 2 && countCodePoints(s) <= max,
      `Must be at most ${max} Unicode code points.`,
    );
}

function nullableCodePointMaxString(max: number) {
  return codePointMaxString(max).nullable();
}

export const dashboardReminderRefSchema = z.object({
  id: z.string().uuid(),
  dueAt: z.string().datetime(),
  scheduledTimezone: z.string().min(1).max(64),
  isOverdue: z.boolean(),
  version: z.number().int().min(1),
});
export type DashboardReminderRefDto = z.infer<typeof dashboardReminderRefSchema>;

export const dashboardResourcePreviewSchema = z.object({
  id: z.string().uuid(),
  originalUrl: z.string().min(1).max(2048),
  normalisedUrl: z.string().min(1).max(2048),
  title: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH),
  extractedTitle: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH).optional(),
  categoryId: z.string().uuid().nullable(),
  categoryName: nullableCodePointMaxString(CATEGORY_NAME_MAX),
  isFavourite: z.boolean(),
  status: z.enum(["active", "archived"]),
  progressStatus: resourceProgressStatusSchema,
  version: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  extractionStatus: extractionStatusSchema,
  enrichmentStatus: enrichmentStatusSchema,
  activeReminder: dashboardReminderRefSchema.nullable(),
});
export type DashboardResourcePreviewDto = z.infer<typeof dashboardResourcePreviewSchema>;

export const dashboardProcessingPreviewSchema = z.object({
  id: z.string().uuid(),
  originalUrl: z.string().min(1).max(2048),
  normalisedUrl: z.string().min(1).max(2048),
  title: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH),
  extractedTitle: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH).optional(),
  categoryName: nullableCodePointMaxString(CATEGORY_NAME_MAX),
  extractionStatus: extractionStatusSchema,
  extractionErrorCode: z.string().max(64).nullable(),
  enrichmentStatus: enrichmentStatusSchema,
  enrichmentErrorCode: z.string().max(64).nullable(),
  autoEnrichmentPending: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type DashboardProcessingPreviewDto = z.infer<typeof dashboardProcessingPreviewSchema>;

export const dashboardReminderPreviewSchema = z.object({
  id: z.string().uuid(),
  resourceId: z.string().uuid(),
  dueAt: z.string().datetime(),
  scheduledTimezone: z.string().min(1).max(64),
  isOverdue: z.boolean(),
  version: z.number().int().min(1),
  source: z.enum(["manual", "ai_deadline"]),
  resource: z.object({
    id: z.string().uuid(),
    title: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH),
    extractedTitle: nullableCodePointMaxString(RESOURCE_TITLE_MAX_LENGTH).optional(),
    originalUrl: z.string().min(1).max(2048),
    normalisedUrl: z.string().min(1).max(2048),
    categoryName: nullableCodePointMaxString(CATEGORY_NAME_MAX),
    progressStatus: resourceProgressStatusSchema,
    isFavourite: z.boolean(),
    version: z.number().int().min(1),
  }),
});
export type DashboardReminderPreviewDto = z.infer<typeof dashboardReminderPreviewSchema>;

export const dashboardNotificationPreviewSchema = z.object({
  id: z.string().uuid(),
  resourceId: z.string().uuid(),
  reminderId: z.string().uuid(),
  kind: z.literal("reminder_due"),
  title: codePointMaxString(NOTIFICATION_LIMITS.MAX_TITLE_LENGTH).refine(
    (s) => countCodePoints(s) >= 1,
    "Must not be empty.",
  ),
  dueAt: z.string().datetime(),
  scheduledTimezone: z.string().min(1).max(64),
  resourceStatus: z.enum(["active", "archived"]),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type DashboardNotificationPreviewDto = z.infer<typeof dashboardNotificationPreviewSchema>;

export const dashboardSummaryCountsSchema = z.object({
  activeResources: z.number().int().min(0),
  archivedResources: z.number().int().min(0),
  unreviewedResources: z.number().int().min(0),
  reviewedResources: z.number().int().min(0),
  completedResources: z.number().int().min(0),
  favourites: z.number().int().min(0),
  upcomingReminders: z.number().int().min(0),
  overdueReminders: z.number().int().min(0),
  processingActive: z.number().int().min(0),
  unreadNotifications: z.number().int().min(0),
});
export type DashboardSummaryCountsDto = z.infer<typeof dashboardSummaryCountsSchema>;

export const dashboardProcessingOverviewSchema = z.object({
  activeTotal: z.number().int().min(0),
  extractionWaiting: z.number().int().min(0),
  extractionCompleted: z.number().int().min(0),
  extractionFailedOrLimited: z.number().int().min(0),
  enrichmentWaiting: z.number().int().min(0),
  enrichmentCompleted: z.number().int().min(0),
  enrichmentFailed: z.number().int().min(0),
  enrichmentQuotaLimited: z.number().int().min(0),
  enrichmentDisabled: z.number().int().min(0),
  pendingAutoEnrichment: z.number().int().min(0),
  manualResources: z.number().int().min(0),
  serverAiAvailable: z.boolean(),
  userAiEnabled: z.boolean(),
  items: z.array(dashboardProcessingPreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
});
export type DashboardProcessingOverviewDto = z.infer<typeof dashboardProcessingOverviewSchema>;

export const dashboardResponseSchema = z.object({
  serverTime: z.string().datetime(),
  accountTimezone: z.string().min(1).max(64),
  previewLimit: z.number().int().min(1).max(DASHBOARD_PREVIEW_LIMIT),
  summary: dashboardSummaryCountsSchema,
  processing: dashboardProcessingOverviewSchema,
  recentResources: z.array(dashboardResourcePreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
  upcomingReminders: z.array(dashboardReminderPreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
  overdueReminders: z.array(dashboardReminderPreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
  favourites: z.array(dashboardResourcePreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
  inboxResources: z.array(dashboardResourcePreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
  notifications: z.array(dashboardNotificationPreviewSchema).max(DASHBOARD_PREVIEW_LIMIT),
});
export type DashboardResponseDto = z.infer<typeof dashboardResponseSchema>;
