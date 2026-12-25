import {
  captureExpectedAuthContext,
  requestJson,
  type ApiResult,
  type ExpectedAuthContext,
} from "../api.js";

export type EnrichmentStatus =
  "disabled" | "not_requested" | "queued" | "processing" | "completed" | "failed" | "quota_limited";

export type SuggestionReviewDecision = "pending" | "accepted" | "rejected" | "corrected";

export interface AiPreferencesPayload {
  aiEnrichmentEnabled: boolean;
  serverAiAvailable: boolean;
  updatedAt: string;
  cancelledJobs?: number;
}

export interface EnrichmentCategorySuggestion {
  name: string;
  matchedCategoryId: string | null;
  matchedCategoryName: string | null;
  reviewStatus: SuggestionReviewDecision;
}

export interface EnrichmentTagSuggestion {
  name: string;
  matchedTagId: string | null;
  matchedTagName: string | null;
  reviewStatus: SuggestionReviewDecision;
}

export interface EnrichmentDeadlineCandidate {
  label: string;
  dateIso: string | null;
  rawText: string;
  precision: "exact_date" | "month_year" | "ambiguous" | "relative";
  timeText: string | null;
  timezoneMentioned: string | null;
  evidence: string;
  isExpired: boolean;
  reviewStatus: SuggestionReviewDecision;
  correctedDateIso: string | null;
  correctedNote: string | null;
  reviewedAt: string | null;
}

export interface EnrichmentDetail {
  enrichmentId: string | null;
  status: EnrichmentStatus;
  errorCode: string | null;
  errorMessage: string | null;
  canRequestEnrichment: boolean;
  serverAiAvailable: boolean;
  userAiEnabled: boolean;
  extractionGeneration: number | null;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  schemaVersion: string | null;
  isSynthetic: boolean;
  suggestedTitle: string | null;
  summary: string | null;
  purpose: string | null;
  purposeDetail: string | null;
  categorySuggestions: EnrichmentCategorySuggestion[];
  tagSuggestions: EnrichmentTagSuggestion[];
  nextActions: string[];
  deadlineCandidates: EnrichmentDeadlineCandidate[];
  uncertaintyNotes: string[];
  titleReviewStatus: SuggestionReviewDecision;
  descriptionReviewStatus: SuggestionReviewDecision;
  requestedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string | null;
  appliedVersion?: number;
}

export type ReviewSuggestionPayload =
  | { action: "apply_title"; expectedEnrichmentId: string; expectedVersion: number }
  | { action: "apply_description"; expectedEnrichmentId: string; expectedVersion: number }
  | {
      action: "accept_category";
      suggestionIndex: number;
      expectedEnrichmentId: string;
      expectedVersion: number;
      existingCategoryId?: string;
      createIfMissing?: boolean;
    }
  | {
      action: "accept_tag";
      suggestionIndex: number;
      expectedEnrichmentId: string;
      expectedVersion: number;
      existingTagId?: string;
      createIfMissing?: boolean;
    }
  | {
      action: "reject_suggestion";
      target: "title" | "description" | "category" | "tag" | "deadline";
      suggestionIndex?: number;
      expectedEnrichmentId: string;
    }
  | {
      action: "review_deadline";
      suggestionIndex: number;
      decision: "accepted" | "rejected" | "corrected";
      correctedDateIso?: string | null;
      clearDate?: boolean;
      correctedNote?: string | null;
      expectedEnrichmentId: string;
    };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const STATUS_SET = new Set<string>([
  "disabled",
  "not_requested",
  "queued",
  "processing",
  "completed",
  "failed",
  "quota_limited",
]);

function isAiPreferencesPayload(v: unknown): v is AiPreferencesPayload {
  return (
    isObj(v) &&
    typeof v.aiEnrichmentEnabled === "boolean" &&
    typeof v.serverAiAvailable === "boolean" &&
    typeof v.updatedAt === "string"
  );
}

function isEnrichmentDetail(v: unknown): v is EnrichmentDetail {
  return (
    isObj(v) &&
    typeof v.status === "string" &&
    STATUS_SET.has(v.status) &&
    typeof v.canRequestEnrichment === "boolean" &&
    typeof v.serverAiAvailable === "boolean" &&
    typeof v.userAiEnabled === "boolean" &&
    typeof v.isSynthetic === "boolean" &&
    Array.isArray(v.categorySuggestions) &&
    Array.isArray(v.tagSuggestions) &&
    Array.isArray(v.nextActions) &&
    Array.isArray(v.deadlineCandidates) &&
    Array.isArray(v.uncertaintyNotes)
  );
}

export const enrichmentApi = {
  getPreferences(
    signal?: AbortSignal,
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<AiPreferencesPayload>> {
    return requestJson<AiPreferencesPayload>("/api/ai/preferences", {
      method: "GET",
      ...(signal ? { signal } : {}),
      expectedContext: authContext ?? captureExpectedAuthContext(),
      validate: isAiPreferencesPayload,
    });
  },

  updatePreferences(
    aiEnrichmentEnabled: boolean,
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<AiPreferencesPayload>> {
    return requestJson<AiPreferencesPayload>("/api/ai/preferences", {
      method: "PATCH",
      body: JSON.stringify({ aiEnrichmentEnabled }),
      expectedContext: authContext ?? captureExpectedAuthContext(),
      validate: isAiPreferencesPayload,
    });
  },

  getEnrichment(
    resourceId: string,
    signal?: AbortSignal,
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<EnrichmentDetail>> {
    return requestJson<EnrichmentDetail>(
      `/api/resources/${encodeURIComponent(resourceId)}/enrichment`,
      {
        method: "GET",
        ...(signal ? { signal } : {}),
        expectedContext: authContext ?? captureExpectedAuthContext(),
        validate: isEnrichmentDetail,
      },
    );
  },

  requestEnrichment(
    resourceId: string,
    body: { expectedExtractionGeneration?: number; expectedVersion?: number },
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<EnrichmentDetail>> {
    return requestJson<EnrichmentDetail>(
      `/api/resources/${encodeURIComponent(resourceId)}/enrichment`,
      {
        method: "POST",
        body: JSON.stringify(body),
        expectedContext: authContext ?? captureExpectedAuthContext(),
        validate: isEnrichmentDetail,
      },
    );
  },

  reviewSuggestion(
    resourceId: string,
    payload: ReviewSuggestionPayload,
    authContext?: ExpectedAuthContext | null,
  ): Promise<ApiResult<EnrichmentDetail>> {
    return requestJson<EnrichmentDetail>(
      `/api/resources/${encodeURIComponent(resourceId)}/enrichment/suggestions`,
      {
        method: "POST",
        body: JSON.stringify(payload),
        expectedContext: authContext ?? captureExpectedAuthContext(),
        validate: isEnrichmentDetail,
      },
    );
  },
};
