import {
  RELATED_RESOURCES_MAX_LIMIT,
  type RelatedMatchReason,
  type RelatedResourceItem,
  type RelatedResourcesResponse,
} from "@saved-resources/shared/intelligence";
import { countCodePoints, isUuid } from "@saved-resources/shared/organisation-validation";
import {
  RESOURCE_TITLE_MAX_LENGTH,
  RESOURCE_URL_MAX_BYTES,
  utf8ByteLength,
} from "@saved-resources/shared/resource-url";
import type { MePayload } from "../api.js";
import type { DictionaryItem, DictionaryListPage } from "./organisation-api.js";
import { isReminderRecord } from "./reminders-api.js";
import type {
  BulkResourceResponse,
  ExtractionDetail,
  ExtractionSummary,
  ResourceDetail,
  ResourceSummary,
} from "./resources-api.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export function isMePayload(value: unknown): value is MePayload {
  if (!isObject(value)) return false;
  const { user, preferences, session } = value;
  if (!isObject(user) || !isObject(preferences) || !isObject(session)) return false;
  return (
    isString(user.id) &&
    user.id.length > 0 &&
    isString(user.name) &&
    isString(user.email) &&
    typeof user.emailVerified === "boolean" &&
    isString(user.createdAt) &&
    isString(user.updatedAt) &&
    isString(preferences.timezone) &&
    isString(preferences.updatedAt) &&
    isString(session.id) &&
    session.id.length > 0 &&
    isString(session.createdAt) &&
    isString(session.updatedAt) &&
    isString(session.expiresAt)
  );
}

import type { ResourceListPage } from "./resources-api.js";

const EXTRACTION_STATUS_SET = new Set([
  "not_requested",
  "queued",
  "processing",
  "extracted",
  "limited",
  "failed",
]);

function isNullableNonNegativeInt(value: unknown): value is number | null {
  return value === null || isNonNegativeInt(value);
}

export function isExtractionSummary(value: unknown): value is ExtractionSummary {
  if (!isObject(value)) return false;
  return (
    isString(value.status) &&
    EXTRACTION_STATUS_SET.has(value.status) &&
    isNullableString(value.errorCode) &&
    isNullableString(value.errorMessage) &&
    isNullableString(value.sourceHost) &&
    typeof value.hasQueryParams === "boolean" &&
    typeof value.requiresQueryConsent === "boolean" &&
    typeof value.canRequestExtraction === "boolean" &&
    (value.title === undefined || isNullableString(value.title)) &&
    isNullableString(value.siteName) &&
    isNullableNonNegativeInt(value.wordCount) &&
    isNullableString(value.extractedAt) &&
    isNullableString(value.updatedAt)
  );
}

export function isExtractionDetail(value: unknown): value is ExtractionDetail {
  if (!isExtractionSummary(value)) return false;
  const obj = value as unknown as Record<string, unknown>;
  return (
    isNullableString(obj.title) &&
    isNullableString(obj.description) &&
    isNullableString(obj.language) &&
    isNullableString(obj.readableText) &&
    isNullableNonNegativeInt(obj.httpStatus) &&
    isNullableString(obj.requestedAt) &&
    isNullableString(obj.startedAt)
  );
}

export function isResourceSummary(value: unknown): value is ResourceSummary {
  if (!isObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.originalUrl) &&
    isString(value.normalisedUrl) &&
    isNullableString(value.title) &&
    isNullableString(value.description) &&
    typeof value.isFavourite === "boolean" &&
    (value.status === "active" || value.status === "archived") &&
    (value.progressStatus === "unreviewed" ||
      value.progressStatus === "reviewed" ||
      value.progressStatus === "completed") &&
    isNullableString(value.reviewedAt) &&
    isNullableString(value.completedAt) &&
    value.processingStatus === "manual" &&
    isNullableString(value.archivedAt) &&
    isNullableString(value.categoryId) &&
    isStringArray(value.tagIds) &&
    typeof value.hasNote === "boolean" &&
    isPositiveInt(value.version) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isExtractionSummary(value.extraction) &&
    (value.activeReminder === null || isReminderRecord(value.activeReminder))
  );
}

export function isResourceDetail(value: unknown): value is ResourceDetail {
  if (!isResourceSummary(value)) return false;
  const obj = value as unknown as Record<string, unknown>;
  return isNullableString(obj.note) && isExtractionDetail(obj.extraction);
}

export function isResourceListPage(value: unknown): value is ResourceListPage {
  if (!isObject(value)) return false;
  return (
    Array.isArray(value.items) &&
    value.items.every(isResourceSummary) &&
    isNullableString(value.nextCursor)
  );
}

export function isDictionaryItem(value: unknown): value is DictionaryItem {
  if (!isObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.name) &&
    isPositiveInt(value.version) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

export function isDictionaryListPage(value: unknown): value is DictionaryListPage {
  if (!isObject(value)) return false;
  return (
    Array.isArray(value.items) &&
    value.items.every(isDictionaryItem) &&
    isNullableString(value.nextCursor)
  );
}

const BULK_ACTIONS = new Set([
  "set-category",
  "add-tags",
  "remove-tags",
  "archive",
  "restore",
  "delete",
]);

export function isBulkResourceResponse(value: unknown): value is BulkResourceResponse {
  if (!isObject(value)) return false;
  return (
    isString(value.action) &&
    BULK_ACTIONS.has(value.action) &&
    isNonNegativeInt(value.requestedCount) &&
    isNonNegativeInt(value.affectedCount) &&
    isNonNegativeInt(value.unchangedCount)
  );
}

const RELATED_MATCH_REASONS = new Set<string>([
  "shared_tags",
  "same_category",
  "same_domain",
  "shared_keywords",
]);
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function isValidIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" && ISO_DATETIME_RE.test(value) && Number.isFinite(Date.parse(value))
  );
}

function isValidBoundedUrl(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && utf8ByteLength(value) <= RESOURCE_URL_MAX_BYTES
  );
}

function isRelatedResourceItem(
  value: unknown,
  sourceResourceId: string,
): value is RelatedResourceItem {
  if (!isObject(value)) return false;
  if (!isString(value.id) || !isUuid(value.id) || value.id === sourceResourceId) return false;
  if (!isValidBoundedUrl(value.originalUrl) || !isValidBoundedUrl(value.normalisedUrl)) {
    return false;
  }
  if (
    value.title !== null &&
    (!isString(value.title) ||
      value.title.length > RESOURCE_TITLE_MAX_LENGTH * 2 ||
      countCodePoints(value.title) > RESOURCE_TITLE_MAX_LENGTH)
  ) {
    return false;
  }
  if (
    value.extractedTitle !== undefined &&
    value.extractedTitle !== null &&
    (!isString(value.extractedTitle) ||
      value.extractedTitle.length > RESOURCE_TITLE_MAX_LENGTH * 2 ||
      countCodePoints(value.extractedTitle) > RESOURCE_TITLE_MAX_LENGTH)
  ) {
    return false;
  }
  if (value.categoryId !== null && (!isString(value.categoryId) || !isUuid(value.categoryId))) {
    return false;
  }
  if (!Array.isArray(value.tagIds) || !value.tagIds.every((id) => isString(id) && isUuid(id))) {
    return false;
  }
  if (typeof value.isFavourite !== "boolean") return false;
  if (value.status !== "active" && value.status !== "archived") return false;
  if (
    value.progressStatus !== "unreviewed" &&
    value.progressStatus !== "reviewed" &&
    value.progressStatus !== "completed"
  ) {
    return false;
  }
  if (!isValidIsoTimestamp(value.updatedAt)) return false;
  if (typeof value.score !== "number" || !Number.isFinite(value.score) || value.score <= 0) {
    return false;
  }
  if (!isNonNegativeInt(value.sharedTagCount)) return false;
  if (!Array.isArray(value.matchReasons) || value.matchReasons.length === 0) return false;
  const seenReasons = new Set<string>();
  for (const reason of value.matchReasons) {
    if (!isString(reason) || !RELATED_MATCH_REASONS.has(reason) || seenReasons.has(reason)) {
      return false;
    }
    seenReasons.add(reason);
  }
  return true;
}

/**
 * Pure, Zod-free, browser-safe runtime guard for `GET /api/resources/:resourceId/related`.
 * Rejects malformed envelopes, mismatched source IDs, unsupported match methods/reasons,
 * non-finite or non-positive scores, oversized arrays, and Unicode-overflowing titles.
 */
export function isRelatedResourcesResponse(
  value: unknown,
  expectedSourceId?: string,
): value is RelatedResourcesResponse {
  if (!isObject(value)) return false;
  if (!isString(value.sourceResourceId) || !isUuid(value.sourceResourceId)) return false;
  if (expectedSourceId !== undefined && value.sourceResourceId !== expectedSourceId) {
    return false;
  }
  if (value.method !== "deterministic_metadata_and_lexical") return false;
  if (!Array.isArray(value.items) || value.items.length > RELATED_RESOURCES_MAX_LIMIT) {
    return false;
  }
  return value.items.every((item) => isRelatedResourceItem(item, value.sourceResourceId as string));
}

export type { RelatedMatchReason };
