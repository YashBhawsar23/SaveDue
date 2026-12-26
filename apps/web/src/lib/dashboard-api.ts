import {
  CATEGORY_NAME_MAX,
  DASHBOARD_PREVIEW_LIMIT,
  ENRICHMENT_STATUSES,
  EXTRACTION_STATUSES,
  NOTIFICATION_LIMITS,
  RESOURCE_TITLE_MAX_LENGTH,
  countCodePoints,
  type DashboardNotificationPreviewDto,
  type DashboardProcessingOverviewDto,
  type DashboardProcessingPreviewDto,
  type DashboardReminderPreviewDto,
  type DashboardReminderRefDto,
  type DashboardResourcePreviewDto,
  type DashboardResponseDto,
  type DashboardSummaryCountsDto,
  type EnrichmentStatus,
  type ExtractionStatus,
  type ResourceProgressStatus,
} from "@saved-resources/shared";
import { requestJson, type ApiResult } from "../api.js";

export type {
  DashboardNotificationPreviewDto,
  DashboardProcessingOverviewDto,
  DashboardProcessingPreviewDto,
  DashboardReminderPreviewDto,
  DashboardReminderRefDto,
  DashboardResourcePreviewDto,
  DashboardResponseDto,
  DashboardSummaryCountsDto,
};

const VALID_EXTRACTION_STATUSES = new Set<string>(EXTRACTION_STATUSES);
const VALID_ENRICHMENT_STATUSES = new Set<string>(ENRICHMENT_STATUSES);
const VALID_PROGRESS_STATUSES = new Set<string>(["unreviewed", "reviewed", "completed"]);
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, maxLen?: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    (maxLen === undefined || value.length <= maxLen)
  );
}

function isNullableString(value: unknown, maxLen?: number): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && (maxLen === undefined || value.length <= maxLen))
  );
}

function isNonEmptyCodePoints(value: unknown, maxCodePoints: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxCodePoints * 2 &&
    countCodePoints(value) <= maxCodePoints
  );
}

function isNullableCodePoints(value: unknown, maxCodePoints: number): value is string | null {
  return (
    value === null ||
    (typeof value === "string" &&
      value.length <= maxCodePoints * 2 &&
      countCodePoints(value) <= maxCodePoints)
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isIsoDatetime(value: unknown): value is string {
  return (
    typeof value === "string" && ISO_DATETIME_RE.test(value) && Number.isFinite(Date.parse(value))
  );
}

function isExtractionStatus(value: unknown): value is ExtractionStatus {
  return typeof value === "string" && VALID_EXTRACTION_STATUSES.has(value);
}

function isEnrichmentStatus(value: unknown): value is EnrichmentStatus {
  return typeof value === "string" && VALID_ENRICHMENT_STATUSES.has(value);
}

function isProgressStatus(value: unknown): value is ResourceProgressStatus {
  return typeof value === "string" && VALID_PROGRESS_STATUSES.has(value);
}

function isReminderRef(value: unknown): value is DashboardReminderRefDto {
  if (!isObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isIsoDatetime(value.dueAt) &&
    isNonEmptyString(value.scheduledTimezone, 64) &&
    typeof value.isOverdue === "boolean" &&
    isPositiveInt(value.version)
  );
}

function isSummary(value: unknown): value is DashboardSummaryCountsDto {
  if (!isObject(value)) return false;
  return (
    isNonNegativeInt(value.activeResources) &&
    isNonNegativeInt(value.archivedResources) &&
    isNonNegativeInt(value.unreviewedResources) &&
    isNonNegativeInt(value.reviewedResources) &&
    isNonNegativeInt(value.completedResources) &&
    isNonNegativeInt(value.favourites) &&
    isNonNegativeInt(value.upcomingReminders) &&
    isNonNegativeInt(value.overdueReminders) &&
    isNonNegativeInt(value.processingActive) &&
    isNonNegativeInt(value.unreadNotifications)
  );
}

function isProcessingItem(value: unknown): value is DashboardProcessingPreviewDto {
  if (!isObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.originalUrl, 2048) &&
    isNonEmptyString(value.normalisedUrl, 2048) &&
    isNullableCodePoints(value.title, RESOURCE_TITLE_MAX_LENGTH) &&
    isNullableCodePoints(value.categoryName, CATEGORY_NAME_MAX) &&
    isExtractionStatus(value.extractionStatus) &&
    isNullableString(value.extractionErrorCode, 64) &&
    isEnrichmentStatus(value.enrichmentStatus) &&
    isNullableString(value.enrichmentErrorCode, 64) &&
    typeof value.autoEnrichmentPending === "boolean" &&
    isIsoDatetime(value.updatedAt)
  );
}

function isProcessingOverview(value: unknown): value is DashboardProcessingOverviewDto {
  if (!isObject(value)) return false;
  return (
    isNonNegativeInt(value.activeTotal) &&
    isNonNegativeInt(value.extractionWaiting) &&
    isNonNegativeInt(value.extractionCompleted) &&
    isNonNegativeInt(value.extractionFailedOrLimited) &&
    isNonNegativeInt(value.enrichmentWaiting) &&
    isNonNegativeInt(value.enrichmentCompleted) &&
    isNonNegativeInt(value.enrichmentFailed) &&
    isNonNegativeInt(value.enrichmentQuotaLimited) &&
    isNonNegativeInt(value.enrichmentDisabled) &&
    isNonNegativeInt(value.pendingAutoEnrichment) &&
    isNonNegativeInt(value.manualResources) &&
    typeof value.serverAiAvailable === "boolean" &&
    typeof value.userAiEnabled === "boolean" &&
    Array.isArray(value.items) &&
    value.items.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.items.every(isProcessingItem)
  );
}

function isResourcePreview(value: unknown): value is DashboardResourcePreviewDto {
  if (!isObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.originalUrl, 2048) &&
    isNonEmptyString(value.normalisedUrl, 2048) &&
    isNullableCodePoints(value.title, RESOURCE_TITLE_MAX_LENGTH) &&
    isNullableString(value.categoryId) &&
    isNullableCodePoints(value.categoryName, CATEGORY_NAME_MAX) &&
    typeof value.isFavourite === "boolean" &&
    (value.status === "active" || value.status === "archived") &&
    isProgressStatus(value.progressStatus) &&
    isPositiveInt(value.version) &&
    isIsoDatetime(value.createdAt) &&
    isIsoDatetime(value.updatedAt) &&
    isExtractionStatus(value.extractionStatus) &&
    isEnrichmentStatus(value.enrichmentStatus) &&
    (value.activeReminder === null || isReminderRef(value.activeReminder))
  );
}

function isReminderPreview(value: unknown): value is DashboardReminderPreviewDto {
  if (!isObject(value) || !isObject(value.resource)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.resourceId) &&
    isIsoDatetime(value.dueAt) &&
    isNonEmptyString(value.scheduledTimezone, 64) &&
    typeof value.isOverdue === "boolean" &&
    isPositiveInt(value.version) &&
    (value.source === "manual" || value.source === "ai_deadline") &&
    isNonEmptyString(value.resource.id) &&
    isNullableCodePoints(value.resource.title, RESOURCE_TITLE_MAX_LENGTH) &&
    isNonEmptyString(value.resource.originalUrl, 2048) &&
    isNonEmptyString(value.resource.normalisedUrl, 2048) &&
    isNullableCodePoints(value.resource.categoryName, CATEGORY_NAME_MAX) &&
    isProgressStatus(value.resource.progressStatus) &&
    typeof value.resource.isFavourite === "boolean" &&
    isPositiveInt(value.resource.version)
  );
}

function isNotificationPreview(value: unknown): value is DashboardNotificationPreviewDto {
  if (!isObject(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.resourceId) &&
    isNonEmptyString(value.reminderId) &&
    value.kind === "reminder_due" &&
    isNonEmptyCodePoints(value.title, NOTIFICATION_LIMITS.MAX_TITLE_LENGTH) &&
    isIsoDatetime(value.dueAt) &&
    isNonEmptyString(value.scheduledTimezone, 64) &&
    (value.resourceStatus === "active" || value.resourceStatus === "archived") &&
    (value.readAt === null || isIsoDatetime(value.readAt)) &&
    isIsoDatetime(value.createdAt)
  );
}

/**
 * Browser-safe runtime guard validating every field consumed by DashboardPage
 * without pulling Zod into the client bundle. Malformed payloads are rejected
 * into a controlled API error rather than crashing React rendering.
 */
export function isDashboardResponse(value: unknown): value is DashboardResponseDto {
  if (!isObject(value)) return false;
  return (
    isIsoDatetime(value.serverTime) &&
    isNonEmptyString(value.accountTimezone, 64) &&
    isPositiveInt(value.previewLimit) &&
    value.previewLimit <= DASHBOARD_PREVIEW_LIMIT &&
    isSummary(value.summary) &&
    isProcessingOverview(value.processing) &&
    Array.isArray(value.recentResources) &&
    value.recentResources.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.recentResources.every(isResourcePreview) &&
    Array.isArray(value.upcomingReminders) &&
    value.upcomingReminders.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.upcomingReminders.every(isReminderPreview) &&
    Array.isArray(value.overdueReminders) &&
    value.overdueReminders.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.overdueReminders.every(isReminderPreview) &&
    Array.isArray(value.favourites) &&
    value.favourites.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.favourites.every(isResourcePreview) &&
    Array.isArray(value.inboxResources) &&
    value.inboxResources.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.inboxResources.every(isResourcePreview) &&
    Array.isArray(value.notifications) &&
    value.notifications.length <= DASHBOARD_PREVIEW_LIMIT &&
    value.notifications.every(isNotificationPreview)
  );
}

export const dashboardApi = {
  get(signal?: AbortSignal): Promise<ApiResult<DashboardResponseDto>> {
    return requestJson("/api/dashboard", {
      method: "GET",
      ...(signal ? { signal } : {}),
      validate: isDashboardResponse,
    });
  },
};
