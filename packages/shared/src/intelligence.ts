import { z } from "zod";
import { resourceStatusSchema } from "./resources.js";

const progressStatusSchema = z.enum(["unreviewed", "reviewed", "completed"]);

export const RELATED_RESOURCES_DEFAULT_LIMIT = 5;
export const RELATED_RESOURCES_MAX_LIMIT = 10;

export const relatedResourcesQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(RELATED_RESOURCES_MAX_LIMIT)
    .default(RELATED_RESOURCES_DEFAULT_LIMIT),
});

export type RelatedResourcesQuery = z.infer<typeof relatedResourcesQuerySchema>;

export const relatedMatchReasonSchema = z.enum([
  "shared_tags",
  "same_category",
  "same_domain",
  "shared_keywords",
]);

export type RelatedMatchReason = z.infer<typeof relatedMatchReasonSchema>;

export const relatedMatchMethodSchema = z.literal("deterministic_metadata_and_lexical");

export type RelatedMatchMethod = z.infer<typeof relatedMatchMethodSchema>;

/**
 * Safe public projection for a related saved resource.
 * Intentionally omits private notes, extracted body text, and any internal scoring vectors.
 */
export const relatedResourceItemSchema = z.object({
  id: z.string().uuid(),
  originalUrl: z.string().min(1),
  normalisedUrl: z.string().min(1),
  title: z.string().nullable(),
  extractedTitle: z.string().nullable().optional(),
  categoryId: z.string().uuid().nullable(),
  tagIds: z.array(z.string().uuid()),
  isFavourite: z.boolean(),
  status: resourceStatusSchema,
  progressStatus: progressStatusSchema,
  updatedAt: z.string().min(1),
  score: z.number().finite().positive(),
  sharedTagCount: z.number().int().min(0),
  matchReasons: z.array(relatedMatchReasonSchema).min(1),
});

export type RelatedResourceItem = z.infer<typeof relatedResourceItemSchema>;

export const relatedResourcesResponseSchema = z.object({
  sourceResourceId: z.string().uuid(),
  method: relatedMatchMethodSchema,
  items: z.array(relatedResourceItemSchema).max(RELATED_RESOURCES_MAX_LIMIT),
});

export type RelatedResourcesResponse = z.infer<typeof relatedResourcesResponseSchema>;
