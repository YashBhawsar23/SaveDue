import { z } from "zod";
import {
  AI_LIMITS,
  DEADLINE_PRECISIONS,
  ENRICHMENT_PURPOSES,
  ENRICHMENT_STATUSES,
  SUGGESTION_REVIEW_DECISIONS,
  isIsoCalendarDateValid,
} from "./enrichment.js";

const forbiddenKeyCheck = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) return true;
  if (Object.prototype.hasOwnProperty.call(val, "__proto__")) return false;
  if (Object.prototype.hasOwnProperty.call(val, "constructor")) return false;
  if (Object.prototype.hasOwnProperty.call(val, "prototype")) return false;
  return true;
};

const safeText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes("\0"), "Null bytes are not allowed.");

export const enrichmentStatusSchema = z.enum(ENRICHMENT_STATUSES);
export const enrichmentPurposeSchema = z.enum(ENRICHMENT_PURPOSES);
export const deadlinePrecisionSchema = z.enum(DEADLINE_PRECISIONS);
export const suggestionReviewDecisionSchema = z.enum(SUGGESTION_REVIEW_DECISIONS);

export const deadlineCandidateSchema = z
  .object({
    label: safeText(AI_LIMITS.MAX_DEADLINE_LABEL_CHARS),
    dateIso: z
      .string()
      .refine((v) => isIsoCalendarDateValid(v), "Must be a valid YYYY-MM-DD calendar date.")
      .nullable(),
    rawText: safeText(AI_LIMITS.MAX_DEADLINE_RAW_TEXT_CHARS),
    precision: deadlinePrecisionSchema,
    timeText: safeText(AI_LIMITS.MAX_DEADLINE_TIME_CHARS).nullable(),
    timezoneMentioned: safeText(AI_LIMITS.MAX_DEADLINE_TZ_CHARS).nullable(),
    evidence: safeText(AI_LIMITS.MAX_DEADLINE_EVIDENCE_CHARS),
    isExpired: z.boolean().default(false),
  })
  .strict()
  .refine(forbiddenKeyCheck, "Forbidden object key.");

export type DeadlineCandidate = z.infer<typeof deadlineCandidateSchema>;

/**
 * Strict, bounded structured AI output schema validated before persistence.
 * Unknown properties, invalid enums, invalid calendar dates, null bytes, and
 * prototype-pollution keys are all rejected.
 */
export const aiStructuredOutputSchema = z
  .object({
    suggestedTitle: safeText(AI_LIMITS.MAX_SUGGESTED_TITLE_CHARS).nullable(),
    summary: safeText(AI_LIMITS.MAX_SUMMARY_CHARS),
    purpose: enrichmentPurposeSchema,
    purposeDetail: safeText(AI_LIMITS.MAX_PURPOSE_DETAIL_CHARS).nullable(),
    categorySuggestions: z
      .array(safeText(AI_LIMITS.MAX_CATEGORY_SUGGESTION_CHARS))
      .max(AI_LIMITS.MAX_CATEGORY_SUGGESTIONS),
    tagSuggestions: z
      .array(safeText(AI_LIMITS.MAX_TAG_SUGGESTION_CHARS))
      .max(AI_LIMITS.MAX_TAG_SUGGESTIONS),
    nextActions: z.array(safeText(AI_LIMITS.MAX_NEXT_ACTION_CHARS)).max(AI_LIMITS.MAX_NEXT_ACTIONS),
    deadlineCandidates: z.array(deadlineCandidateSchema).max(AI_LIMITS.MAX_DEADLINE_CANDIDATES),
    uncertaintyNotes: z
      .array(safeText(AI_LIMITS.MAX_UNCERTAINTY_NOTE_CHARS))
      .max(AI_LIMITS.MAX_UNCERTAINTY_NOTES),
  })
  .strict()
  .refine(forbiddenKeyCheck, "Forbidden object key.");

export type AiStructuredOutput = z.infer<typeof aiStructuredOutputSchema>;

export const enrichmentJobPayloadSchema = z
  .object({
    resourceId: z.uuid(),
    generation: z.number().int().min(1),
    sourceExtractionGeneration: z.number().int().min(1),
    enrichmentId: z.uuid().optional(),
  })
  .strict();

export type EnrichmentJobPayload = z.infer<typeof enrichmentJobPayloadSchema>;

// ============================================================================
// Owner-facing API request / response contracts
// ============================================================================

export const aiPreferencesResponseSchema = z
  .object({
    aiEnrichmentEnabled: z.boolean(),
    serverAiAvailable: z.boolean(),
    updatedAt: z.string(),
  })
  .strict();
export type AiPreferencesResponse = z.infer<typeof aiPreferencesResponseSchema>;

export const updateAiPreferencesRequestSchema = z
  .object({
    aiEnrichmentEnabled: z.boolean(),
  })
  .strict();
export type UpdateAiPreferencesRequest = z.infer<typeof updateAiPreferencesRequestSchema>;

export const requestEnrichmentBodySchema = z
  .object({
    expectedExtractionGeneration: z.number().int().min(1).optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();
export type RequestEnrichmentBody = z.infer<typeof requestEnrichmentBodySchema>;

export const suggestionReviewsSchema = z
  .object({
    title: suggestionReviewDecisionSchema.optional(),
    description: suggestionReviewDecisionSchema.optional(),
    categories: z.record(z.string(), suggestionReviewDecisionSchema).optional(),
    tags: z.record(z.string(), suggestionReviewDecisionSchema).optional(),
    deadlines: z
      .record(
        z.string(),
        z
          .object({
            decision: suggestionReviewDecisionSchema,
            correctedDateIso: z
              .string()
              .refine((v) => isIsoCalendarDateValid(v), "Invalid YYYY-MM-DD calendar date.")
              .nullable()
              .optional(),
            correctedNote: safeText(200).nullable().optional(),
            reviewedAt: z.string(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type SuggestionReviews = z.infer<typeof suggestionReviewsSchema>;

export const reviewSuggestionRequestSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("apply_title"),
      expectedEnrichmentId: z.uuid(),
      expectedVersion: z.number().int().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("apply_description"),
      expectedEnrichmentId: z.uuid(),
      expectedVersion: z.number().int().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("accept_category"),
      suggestionIndex: z
        .number()
        .int()
        .min(0)
        .max(AI_LIMITS.MAX_CATEGORY_SUGGESTIONS - 1),
      expectedEnrichmentId: z.uuid(),
      expectedVersion: z.number().int().min(1),
      existingCategoryId: z.uuid().optional(),
      createIfMissing: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("accept_tag"),
      suggestionIndex: z
        .number()
        .int()
        .min(0)
        .max(AI_LIMITS.MAX_TAG_SUGGESTIONS - 1),
      expectedEnrichmentId: z.uuid(),
      expectedVersion: z.number().int().min(1),
      existingTagId: z.uuid().optional(),
      createIfMissing: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("reject_suggestion"),
      target: z.enum(["title", "description", "category", "tag", "deadline"]),
      suggestionIndex: z
        .number()
        .int()
        .min(0)
        .max(AI_LIMITS.MAX_TAG_SUGGESTIONS - 1)
        .optional(),
      expectedEnrichmentId: z.uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("review_deadline"),
      suggestionIndex: z
        .number()
        .int()
        .min(0)
        .max(AI_LIMITS.MAX_DEADLINE_CANDIDATES - 1),
      decision: z.enum(["accepted", "rejected", "corrected"]),
      correctedDateIso: z
        .string()
        .refine((v) => isIsoCalendarDateValid(v), "Must be a valid YYYY-MM-DD calendar date.")
        .nullable()
        .optional(),
      clearDate: z.boolean().optional(),
      correctedNote: safeText(200).nullable().optional(),
      expectedEnrichmentId: z.uuid(),
    })
    .strict()
    .superRefine((data, ctx) => {
      if (data.decision === "corrected") {
        const hasDate = typeof data.correctedDateIso === "string";
        if (!hasDate && data.clearDate !== true) {
          ctx.addIssue({
            code: "custom",
            path: ["correctedDateIso"],
            message:
              "Provide a valid YYYY-MM-DD date or explicitly confirm clearing the date (`clearDate: true`).",
          });
        }
        if (hasDate && data.clearDate === true) {
          ctx.addIssue({
            code: "custom",
            path: ["clearDate"],
            message: "Cannot set both a corrected date and `clearDate: true`.",
          });
        }
      }
    }),
]);
export type ReviewSuggestionRequest = z.infer<typeof reviewSuggestionRequestSchema>;

export const localCategoryMatchSchema = z.object({
  name: z.string(),
  matchedCategoryId: z.uuid().nullable(),
  matchedCategoryName: z.string().nullable(),
  reviewStatus: suggestionReviewDecisionSchema,
});

export const localTagMatchSchema = z.object({
  name: z.string(),
  matchedTagId: z.uuid().nullable(),
  matchedTagName: z.string().nullable(),
  reviewStatus: suggestionReviewDecisionSchema,
});

export const enrichmentDetailResponseSchema = z.object({
  enrichmentId: z.uuid().nullable(),
  status: enrichmentStatusSchema,
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  canRequestEnrichment: z.boolean(),
  serverAiAvailable: z.boolean(),
  userAiEnabled: z.boolean(),
  extractionGeneration: z.number().int().min(1).nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  promptVersion: z.string().nullable(),
  schemaVersion: z.string().nullable(),
  isSynthetic: z.boolean(),
  suggestedTitle: z.string().nullable(),
  summary: z.string().nullable(),
  purpose: enrichmentPurposeSchema.nullable(),
  purposeDetail: z.string().nullable(),
  categorySuggestions: z.array(localCategoryMatchSchema),
  tagSuggestions: z.array(localTagMatchSchema),
  nextActions: z.array(z.string()),
  deadlineCandidates: z.array(
    deadlineCandidateSchema.extend({
      reviewStatus: suggestionReviewDecisionSchema,
      correctedDateIso: z.string().nullable(),
      correctedNote: z.string().nullable(),
      reviewedAt: z.string().nullable(),
    }),
  ),
  uncertaintyNotes: z.array(z.string()),
  titleReviewStatus: suggestionReviewDecisionSchema,
  descriptionReviewStatus: suggestionReviewDecisionSchema,
  requestedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type EnrichmentDetailResponse = z.infer<typeof enrichmentDetailResponseSchema>;
