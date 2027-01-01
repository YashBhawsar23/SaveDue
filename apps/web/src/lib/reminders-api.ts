import {
  captureExpectedAuthContext,
  requestJson,
  type ApiResult,
  type ExpectedAuthContext,
} from "../api.js";
import type { ResourceProgressStatus, ResourceStatus } from "./resources-api.js";

export type ReminderStatus = "scheduled" | "completed" | "cancelled";
export type ReminderSource = "manual" | "ai_deadline";
export type ReminderView = "upcoming" | "overdue";
export type ReminderDisambiguation = "earlier" | "later";
export type ReminderSnoozeMode = "15m" | "1h" | "tomorrow" | "custom";

export interface ReminderRecordDto {
  id: string;
  resourceId: string;
  dueAt: string;
  scheduledTimezone: string;
  status: ReminderStatus;
  isOverdue: boolean;
  version: number;
  source: ReminderSource;
  sourceEnrichmentId: string | null;
  sourceExtractionGeneration: number | null;
  sourceDeadlineIndex: number | null;
  sourceDeadlineDecision: "accepted" | "corrected" | null;
  sourceDeadlineDateIso: string | null;
  sourceDeadlineLabel: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderListItemDto extends ReminderRecordDto {
  resource: {
    id: string;
    title: string | null;
    extractedTitle?: string | null;
    originalUrl: string;
    normalisedUrl: string;
    status: ResourceStatus;
    progressStatus: ResourceProgressStatus;
    isFavourite: boolean;
    categoryId: string | null;
    version: number;
  };
}

export interface ResourceReminderPayload {
  reminder: ReminderRecordDto | null;
  accountTimezone: string;
}

export interface ReminderListPayload {
  view: ReminderView;
  accountTimezone: string;
  serverTime: string;
  items: ReminderListItemDto[];
  nextCursor: string | null;
}

export interface ReminderSchedulePayload {
  localDate: string;
  localTime: string;
  expectedTimezone?: string;
  disambiguation?: ReminderDisambiguation;
  expectedOffsetMinutes?: number;
}

export interface AiDeadlineProvenancePayload {
  enrichmentId: string;
  extractionGeneration: number;
  deadlineIndex: number;
  expectedDecision: "accepted" | "corrected";
  expectedDateIso: string | null;
}

export interface AmbiguousCandidate {
  occurrence: ReminderDisambiguation;
  utcIso: string;
  offsetMinutes: number;
  offsetLabel: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableInt(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}

export function isReminderRecord(value: unknown): value is ReminderRecordDto {
  if (!isObject(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.resourceId === "string" &&
    typeof value.dueAt === "string" &&
    typeof value.scheduledTimezone === "string" &&
    (value.status === "scheduled" ||
      value.status === "completed" ||
      value.status === "cancelled") &&
    typeof value.isOverdue === "boolean" &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    (value.source === "manual" || value.source === "ai_deadline") &&
    isNullableString(value.sourceEnrichmentId) &&
    isNullableInt(value.sourceExtractionGeneration) &&
    isNullableInt(value.sourceDeadlineIndex) &&
    (value.sourceDeadlineDecision === null ||
      value.sourceDeadlineDecision === "accepted" ||
      value.sourceDeadlineDecision === "corrected") &&
    isNullableString(value.sourceDeadlineDateIso) &&
    isNullableString(value.sourceDeadlineLabel) &&
    isNullableString(value.completedAt) &&
    isNullableString(value.cancelledAt) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

function isResourceReminderPayload(value: unknown): value is ResourceReminderPayload {
  if (!isObject(value)) return false;
  return (
    (value.reminder === null || isReminderRecord(value.reminder)) &&
    typeof value.accountTimezone === "string"
  );
}

function isReminderListItem(value: unknown): value is ReminderListItemDto {
  if (!isReminderRecord(value)) return false;
  const obj = value as unknown as Record<string, unknown>;
  if (!isObject(obj.resource)) return false;
  const r = obj.resource;
  return (
    typeof r.id === "string" &&
    isNullableString(r.title) &&
    (r.extractedTitle === undefined || isNullableString(r.extractedTitle)) &&
    typeof r.originalUrl === "string" &&
    typeof r.normalisedUrl === "string" &&
    (r.status === "active" || r.status === "archived") &&
    (r.progressStatus === "unreviewed" ||
      r.progressStatus === "reviewed" ||
      r.progressStatus === "completed") &&
    typeof r.isFavourite === "boolean" &&
    isNullableString(r.categoryId) &&
    typeof r.version === "number"
  );
}

function isReminderListPayload(value: unknown): value is ReminderListPayload {
  if (!isObject(value)) return false;
  return (
    (value.view === "upcoming" || value.view === "overdue") &&
    typeof value.accountTimezone === "string" &&
    typeof value.serverTime === "string" &&
    Array.isArray(value.items) &&
    value.items.every(isReminderListItem) &&
    isNullableString(value.nextCursor)
  );
}

function ctxOpts(authContext?: ExpectedAuthContext | null) {
  const expectedContext = authContext ?? captureExpectedAuthContext();
  return expectedContext ? { expectedContext } : {};
}

export const remindersApi = {
  list(params: {
    view: ReminderView;
    limit?: number;
    cursor?: string | null;
    signal?: AbortSignal;
    authContext?: ExpectedAuthContext | null;
  }): Promise<ApiResult<ReminderListPayload>> {
    const qs = new URLSearchParams();
    qs.set("view", params.view);
    qs.set("limit", String(params.limit ?? 25));
    if (params.cursor) qs.set("cursor", params.cursor);
    return requestJson<ReminderListPayload>(`/api/reminders?${qs.toString()}`, {
      method: "GET",
      validate: isReminderListPayload,
      ...ctxOpts(params.authContext),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  },
  getForResource(
    resourceId: string,
    signal?: AbortSignal,
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder`,
      {
        method: "GET",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        ...(signal ? { signal } : {}),
      },
    );
  },
  create(
    resourceId: string,
    payload: ReminderSchedulePayload & { aiProvenance?: AiDeadlineProvenancePayload },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder`,
      {
        method: "POST",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        body: JSON.stringify(payload),
      },
    );
  },
  reschedule(
    resourceId: string,
    payload: ReminderSchedulePayload & { reminderId: string; expectedVersion: number },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder`,
      {
        method: "PATCH",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        body: JSON.stringify(payload),
      },
    );
  },
  snooze(
    resourceId: string,
    payload: {
      reminderId: string;
      expectedVersion: number;
      mode: ReminderSnoozeMode;
      localDate?: string;
      localTime?: string;
      expectedTimezone?: string;
      disambiguation?: ReminderDisambiguation;
      expectedOffsetMinutes?: number;
    },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder/snooze`,
      {
        method: "POST",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        body: JSON.stringify(payload),
      },
    );
  },
  complete(
    resourceId: string,
    payload: { reminderId: string; expectedVersion: number },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder/complete`,
      {
        method: "POST",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        body: JSON.stringify(payload),
      },
    );
  },
  cancel(
    resourceId: string,
    payload: { reminderId: string; expectedVersion: number },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<ResourceReminderPayload>> {
    return requestJson<ResourceReminderPayload>(
      `/api/resources/${encodeURIComponent(resourceId)}/reminder/cancel`,
      {
        method: "POST",
        validate: isResourceReminderPayload,
        ...ctxOpts(authContext),
        body: JSON.stringify(payload),
      },
    );
  },
};
