import { z } from "zod";
import { EXTRACTION_ERROR_CODES, EXTRACTION_STATUSES } from "./extraction.js";

export const extractionStatusSchema = z.enum(EXTRACTION_STATUSES);
export const extractionErrorCodeSchema = z.enum(EXTRACTION_ERROR_CODES);

export const extractionJobPayloadSchema = z
  .object({
    resourceId: z.uuid("Must be a valid UUID"),
    generation: z.number().int().min(1),
  })
  .strict();

export type ExtractionJobPayload = z.infer<typeof extractionJobPayloadSchema>;

export const requestExtractionBodySchema = z
  .object({
    allowQueryParams: z.boolean().optional(),
    /** Exact fragment-stripped normalised URL confirmed by the user (required with allowQueryParams: true). */
    expectedUrl: z.string().min(1).max(2048).optional(),
    /** Optional optimistic resource version check preventing stale-tab consent races. */
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

export type RequestExtractionBody = z.infer<typeof requestExtractionBodySchema>;

export const extractionSummarySchema = z.object({
  status: extractionStatusSchema,
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  sourceHost: z.string().nullable(),
  hasQueryParams: z.boolean(),
  requiresQueryConsent: z.boolean(),
  canRequestExtraction: z.boolean(),
  siteName: z.string().nullable(),
  wordCount: z.number().int().min(0).nullable(),
  extractedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export type ExtractionSummary = z.infer<typeof extractionSummarySchema>;

export const extractionDetailSchema = extractionSummarySchema.extend({
  title: z.string().nullable(),
  description: z.string().nullable(),
  language: z.string().nullable(),
  readableText: z.string().nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  requestedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
});

export type ExtractionDetail = z.infer<typeof extractionDetailSchema>;
