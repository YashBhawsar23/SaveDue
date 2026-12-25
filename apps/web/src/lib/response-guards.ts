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
