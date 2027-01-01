import type { RelatedResourcesResponse } from "@saved-resources/shared/intelligence";
import { SESSION_CONTEXT_MISMATCH_CODE } from "@saved-resources/shared/constants";
import {
  DEFAULT_RESOURCE_SORT,
  type ResourceSort,
} from "@saved-resources/shared/search-validation";
import {
  getTitleHostnameLabel,
  resolveResourceDisplayTitle,
  type ResolvedResourceTitle,
} from "@saved-resources/shared/resource-title";
import { validateAndNormalizeResourceUrl } from "@saved-resources/shared/resource-url";
import { requestJson, type ApiResult, type CapturedAuthContext } from "../api.js";
import {
  isBulkResourceResponse,
  isRelatedResourcesResponse,
  isResourceDetail,
  isResourceListPage,
} from "./response-guards.js";

import type { ReminderRecordDto, ReminderSchedulePayload } from "./reminders-api.js";

export type ResourceStatus = "active" | "archived";
export type ResourceProgressStatus = "unreviewed" | "reviewed" | "completed";

export type ExtractionStatus =
  "not_requested" | "queued" | "processing" | "extracted" | "limited" | "failed";

export interface ExtractionSummary {
  status: ExtractionStatus;
  errorCode: string | null;
  errorMessage: string | null;
  sourceHost: string | null;
  hasQueryParams: boolean;
  requiresQueryConsent: boolean;
  canRequestExtraction: boolean;
  title: string | null;
  siteName: string | null;
  wordCount: number | null;
  extractedAt: string | null;
  updatedAt: string | null;
}

export interface ExtractionDetail extends ExtractionSummary {
  description: string | null;
  language: string | null;
  readableText: string | null;
  httpStatus: number | null;
  requestedAt: string | null;
  startedAt: string | null;
}

export interface ResourceSummary {
  id: string;
  originalUrl: string;
  normalisedUrl: string;
  title: string | null;
  description: string | null;
  isFavourite: boolean;
  status: ResourceStatus;
  progressStatus: ResourceProgressStatus;
  reviewedAt: string | null;
  completedAt: string | null;
  processingStatus: "manual";
  archivedAt: string | null;
  categoryId: string | null;
  tagIds: string[];
  hasNote: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  extraction: ExtractionSummary;
  activeReminder: ReminderRecordDto | null;
}

export interface ResourceDetail extends ResourceSummary {
  note: string | null;
  extraction: ExtractionDetail;
}

export interface ResourceListPage {
  items: ResourceSummary[];
  nextCursor: string | null;
}

export interface CreateResourceInput {
  url: string;
  title?: string | null;
  description?: string | null;
  categoryId?: string | null;
  tagIds?: string[];
  note?: string | null;
  reminder?: ReminderSchedulePayload;
}

export interface UpdateResourceInput {
  expectedVersion: number;
  url?: string;
  title?: string | null;
  description?: string | null;
  isFavourite?: boolean;
  status?: ResourceStatus;
  progressStatus?: ResourceProgressStatus;
  categoryId?: string | null;
  tagIds?: string[];
  note?: string | null;
}

export interface BulkItemRef {
  resourceId: string;
  expectedVersion: number;
}

export type BulkResourceRequest =
  | { action: "set-category"; items: BulkItemRef[]; categoryId: string | null }
  | { action: "add-tags"; items: BulkItemRef[]; tagIds: string[] }
  | { action: "remove-tags"; items: BulkItemRef[]; tagIds: string[] }
  | { action: "archive"; items: BulkItemRef[] }
  | { action: "restore"; items: BulkItemRef[] }
  | { action: "delete"; items: BulkItemRef[] };

export interface BulkResourceResponse {
  action: BulkResourceRequest["action"];
  requestedCount: number;
  affectedCount: number;
  unchangedCount: number;
}

export const RESOURCE_PAGE_LIMIT = 25;

export function isResourceArchived(resource: Pick<ResourceSummary, "status">): boolean {
  return resource.status === "archived";
}

export function getResourceHref(
  resource: Pick<ResourceSummary, "originalUrl" | "normalisedUrl">,
): string {
  return resource.normalisedUrl || resource.originalUrl;
}

export function isSafeExternalHttpUrl(raw: string): boolean {
  const result = validateAndNormalizeResourceUrl(raw);
  return result.valid;
}

export function getHostnameLabel(raw: string): string {
  return getTitleHostnameLabel(raw);
}

export type ResourceTitleInput = {
  title?: string | null | undefined;
  extractedTitle?: string | null | undefined;
  originalUrl: string;
  normalisedUrl: string;
  extraction?:
    | {
        title?: string | null | undefined;
        siteName?: string | null | undefined;
      }
    | undefined;
};

export function resolveResourceTitleMeta(resource: ResourceTitleInput): ResolvedResourceTitle {
  const url = getResourceHref(resource);
  const extractedTitle = resource.extraction?.title ?? resource.extractedTitle ?? null;
  return resolveResourceDisplayTitle({
    userTitle: resource.title,
    extractedTitle,
    siteName: resource.extraction?.siteName ?? null,
    url,
  });
}

export function getResourceDisplayTitle(resource: ResourceTitleInput): string {
  return resolveResourceTitleMeta(resource).title;
}

export function formatTimestamp(iso: string, timezone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      ...(timezone ? { timeZone: timezone } : {}),
    });
  } catch {
    return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
}

export function formatShortDate(iso: string, timezone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleDateString(undefined, {
      dateStyle: "medium",
      ...(timezone ? { timeZone: timezone } : {}),
    });
  } catch {
    return date.toLocaleDateString(undefined, { dateStyle: "medium" });
  }
}

export function mapApiErrorMessage(res: ApiResult<unknown>, fallback: string): string {
  if (res.errorCode === SESSION_CONTEXT_MISMATCH_CODE) {
    return "Your active session changed in another tab. Please sign in again to continue safely.";
  }
  if (res.errorCode === "INVALID_RESPONSE" || res.errorCode === "READ_ERROR") {
    return (
      res.message ?? "Received an unexpected response from the server. Please refresh and verify."
    );
  }
  if (res.status === 429) {
    return res.retryAfterSeconds
      ? `Too many requests. Please wait about ${res.retryAfterSeconds} second(s) and try again.`
      : "Too many requests. Please wait a moment and try again.";
  }
  if (res.status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (res.status === 403) {
    return "You do not have permission to perform this action.";
  }
  if (res.status === 404) {
    return "This item could not be found. It may have been deleted.";
  }
  if (res.status === 503 || res.status === 502 || res.status === 504) {
    return "The service is temporarily unavailable. Please try again in a moment.";
  }
  if (res.errorCode === "NETWORK_ERROR") {
    return "Unable to reach the server. Please check your connection and try again.";
  }
  return res.message ?? fallback;
}

function contextOpts(ctx?: CapturedAuthContext | null) {
  if (!ctx) return {};
  return {
    expectedContext: { userId: ctx.userId, sessionId: ctx.sessionId },
    expectedGeneration: ctx.generation,
  };
}

export interface ResourceSearchParams {
  q?: string | undefined;
  categoryId?: string | null | undefined;
  tagIds?: string[] | undefined;
  status?: ResourceStatus | null | undefined;
  isFavourite?: boolean | null | undefined;
  processingStatus?: "manual" | null | undefined;
  savedFrom?: string | null | undefined;
  savedTo?: string | null | undefined;
  sort?: ResourceSort | undefined;
}

export const resourcesApi = {
  list(
    params: ResourceSearchParams & {
      limit?: number;
      cursor?: string | null;
      signal?: AbortSignal;
      authContext?: CapturedAuthContext | null;
    } = {},
  ) {
    const qs = new URLSearchParams();
    qs.set("limit", String(params.limit ?? RESOURCE_PAGE_LIMIT));
    if (params.q && params.q.trim().length > 0) qs.set("q", params.q.trim());
    if (params.categoryId) qs.set("categoryId", params.categoryId);
    if (params.tagIds && params.tagIds.length > 0) {
      qs.set("tagIds", [...params.tagIds].sort().join(","));
    }
    if (params.status) qs.set("status", params.status);
    if (params.isFavourite !== undefined && params.isFavourite !== null) {
      qs.set("isFavourite", String(params.isFavourite));
    }
    if (params.processingStatus) qs.set("processingStatus", params.processingStatus);
    if (params.savedFrom) qs.set("savedFrom", params.savedFrom);
    if (params.savedTo) qs.set("savedTo", params.savedTo);
    if (params.sort && params.sort !== DEFAULT_RESOURCE_SORT) qs.set("sort", params.sort);
    if (params.cursor) qs.set("cursor", params.cursor);
    return requestJson<ResourceListPage>(`/api/resources?${qs.toString()}`, {
      method: "GET",
      validate: isResourceListPage,
      ...contextOpts(params.authContext),
      ...(params.signal ? { signal: params.signal } : {}),
    });
  },
  get(resourceId: string, signal?: AbortSignal, authContext?: CapturedAuthContext | null) {
    return requestJson<ResourceDetail>(`/api/resources/${encodeURIComponent(resourceId)}`, {
      method: "GET",
      validate: isResourceDetail,
      ...contextOpts(authContext),
      ...(signal ? { signal } : {}),
    });
  },
  create(input: CreateResourceInput, authContext?: CapturedAuthContext | null) {
    return requestJson<ResourceDetail>("/api/resources", {
      method: "POST",
      validate: isResourceDetail,
      ...contextOpts(authContext),
      body: JSON.stringify(input),
    });
  },
  update(resourceId: string, input: UpdateResourceInput, authContext?: CapturedAuthContext | null) {
    return requestJson<ResourceDetail>(`/api/resources/${encodeURIComponent(resourceId)}`, {
      method: "PATCH",
      validate: isResourceDetail,
      ...contextOpts(authContext),
      body: JSON.stringify(input),
    });
  },
  delete(resourceId: string, authContext?: CapturedAuthContext | null) {
    return requestJson<void>(`/api/resources/${encodeURIComponent(resourceId)}`, {
      method: "DELETE",
      ...contextOpts(authContext),
    });
  },
  bulk(input: BulkResourceRequest, authContext?: CapturedAuthContext | null) {
    return requestJson<BulkResourceResponse>("/api/resources/bulk", {
      method: "POST",
      validate: isBulkResourceResponse,
      ...contextOpts(authContext),
      body: JSON.stringify(input),
    });
  },
  requestExtraction(
    resourceId: string,
    input: { allowQueryParams?: boolean; expectedUrl?: string; expectedVersion?: number } = {},
    authContext?: CapturedAuthContext | null,
  ) {
    return requestJson<ResourceDetail>(
      `/api/resources/${encodeURIComponent(resourceId)}/extraction`,
      {
        method: "POST",
        validate: isResourceDetail,
        ...contextOpts(authContext),
        body: JSON.stringify(input),
      },
    );
  },
  getRelatedResources(
    resourceId: string,
    limit = 5,
    signal?: AbortSignal,
    authContext?: CapturedAuthContext | null,
  ) {
    const safeLimit = Math.max(1, Math.min(10, Math.trunc(limit)));
    return requestJson<RelatedResourcesResponse>(
      `/api/resources/${encodeURIComponent(resourceId)}/related?limit=${safeLimit}`,
      {
        method: "GET",
        validate: (value) => isRelatedResourcesResponse(value, resourceId),
        ...contextOpts(authContext),
        ...(signal ? { signal } : {}),
      },
    );
  },
};
