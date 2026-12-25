import {
  DEFAULT_RESOURCE_SORT,
  RESOURCE_SORT_VALUES,
  SEARCH_QUERY_MAX_BYTES,
  UNCATEGORISED_FILTER_VALUE,
  isValidCalendarDate,
  isValidUuid,
  normalizeSearchQuery,
  parseTagIdsFilter,
} from "./search-validation.js";
import {
  extractionDetailSchema,
  extractionStatusSchema,
  extractionSummarySchema,
} from "./extraction-schemas.js";
import {
  reminderScheduleInputSchema,
  reminderSummarySchema,
  resourceProgressStatusSchema,
} from "./reminders-schemas.js";
import { organisationFields } from "./organisation.js";
import { z } from "zod";
import {
  RESOURCE_CURSOR_MAX_LENGTH,
  RESOURCE_DESCRIPTION_MAX_LENGTH,
  RESOURCE_LIST_DEFAULT_LIMIT,
  RESOURCE_LIST_MAX_LIMIT,
  RESOURCE_TITLE_MAX_LENGTH,
  validateAndNormalizeResourceUrl,
  validateOptionalResourceText,
} from "./resource-url.js";

export const resourceStatusSchema = z.enum(["active", "archived"]);
export type ResourceStatus = z.infer<typeof resourceStatusSchema>;

export const resourceProcessingStatusSchema = z.enum(["manual"]);
export type ResourceProcessingStatus = z.infer<typeof resourceProcessingStatusSchema>;

export const resourceIdParamsSchema = z
  .object({
    resourceId: z.uuid("Must be a valid UUID"),
  })
  .strict();

const resourceUrlFieldSchema = z.string().superRefine((value, ctx) => {
  const result = validateAndNormalizeResourceUrl(value);
  if (!result.valid) {
    ctx.addIssue({
      code: "custom",
      message: result.error,
    });
  }
});

const resourceTitleFieldSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    const result = validateOptionalResourceText(value, RESOURCE_TITLE_MAX_LENGTH, {
      allowMultiline: false,
      fieldLabel: "Title",
    });
    if (!result.valid) {
      ctx.addIssue({ code: "custom", message: result.error });
    }
  });

const resourceDescriptionFieldSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    const result = validateOptionalResourceText(value, RESOURCE_DESCRIPTION_MAX_LENGTH, {
      allowMultiline: true,
      fieldLabel: "Description",
    });
    if (!result.valid) {
      ctx.addIssue({ code: "custom", message: result.error });
    }
  });

/**
 * Strict creation schema for save-first resource creation (Stages 04–05).
 * Only `url` is required; `title`, `description`, `categoryId`, `tagIds`, and
 * plain-text `note` are optional user-authored fields.
 * Unknown/system/AI/deferred fields (e.g. `userId`, `id`, `processingStatus`, `notes`,
 * `reminders`, `tags`, `categories`) are rejected outright (never silently ignored).
 */
export const createResourceRequestSchema = z
  .object({
    url: resourceUrlFieldSchema,
    ...organisationFields,
    title: resourceTitleFieldSchema.optional(),
    description: resourceDescriptionFieldSchema.optional(),
    reminder: reminderScheduleInputSchema.optional(),
  })
  .strict();

export type CreateResourceRequest = z.infer<typeof createResourceRequestSchema>;

/**
 * Strict update schema enforcing optimistic concurrency (`expectedVersion`).
 * - Omitted fields remain unchanged.
 * - Explicit `null` on `title` or `description` clears the field.
 * - At least one mutable field must be supplied alongside `expectedVersion`.
 */
export const updateResourceRequestSchema = z
  .object({
    expectedVersion: z.number().int("Must be an integer").min(1, "Must be at least 1"),
    url: resourceUrlFieldSchema.optional(),
    ...organisationFields,
    title: resourceTitleFieldSchema.optional(),
    description: resourceDescriptionFieldSchema.optional(),
    isFavourite: z.boolean().optional(),
    status: resourceStatusSchema.optional(),
    progressStatus: resourceProgressStatusSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.url !== undefined ||
      data.title !== undefined ||
      data.description !== undefined ||
      data.isFavourite !== undefined ||
      data.status !== undefined ||
      data.progressStatus !== undefined ||
      data.categoryId !== undefined ||
      data.note !== undefined ||
      data.tagIds !== undefined,
    {
      message: "At least one field to update must be provided alongside expectedVersion.",
    },
  );

export type UpdateResourceRequest = z.infer<typeof updateResourceRequestSchema>;

const strictBooleanQueryParam = z.enum(["true", "false"]).transform((v) => v === "true");

const searchQueryParamSchema = z.string().superRefine((value, ctx) => {
  const res = normalizeSearchQuery(value);
  if (!res.valid) {
    ctx.addIssue({ code: "custom", message: res.error });
  }
});

const categoryFilterParamSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (value === UNCATEGORISED_FILTER_VALUE) return;
    if (!isValidUuid(value)) {
      ctx.addIssue({
        code: "custom",
        message: `Must be a valid UUID or "${UNCATEGORISED_FILTER_VALUE}".`,
      });
    }
  })
  .transform((value) => (value === UNCATEGORISED_FILTER_VALUE ? value : value.toLowerCase()));

const tagIdsFilterParamSchema = z
  .string()
  .superRefine((value, ctx) => {
    const res = parseTagIdsFilter(value);
    if (!res.valid) {
      ctx.addIssue({ code: "custom", message: res.error });
    }
  })
  .transform((value) => {
    const res = parseTagIdsFilter(value);
    return res.valid ? res.tagIds : [];
  });

const calendarDateQueryParamSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (!isValidCalendarDate(value)) {
      ctx.addIssue({ code: "custom", message: "Must be a valid YYYY-MM-DD calendar date." });
    }
  });

export const resourceSortSchema = z.enum(RESOURCE_SORT_VALUES);

export const listResourcesQuerySchema = z
  .object({
    q: searchQueryParamSchema.optional(),
    categoryId: categoryFilterParamSchema.optional(),
    tagIds: tagIdsFilterParamSchema.optional(),
    status: resourceStatusSchema.optional(),
    isFavourite: strictBooleanQueryParam.optional(),
    processingStatus: resourceProcessingStatusSchema.optional(),
    extractionStatus: extractionStatusSchema.optional(),
    savedFrom: calendarDateQueryParamSchema.optional(),
    savedTo: calendarDateQueryParamSchema.optional(),
    sort: resourceSortSchema.default(DEFAULT_RESOURCE_SORT),
    limit: z.coerce
      .number()
      .int("Must be an integer")
      .min(1, "Must be at least 1")
      .max(RESOURCE_LIST_MAX_LIMIT, `Must be at most ${RESOURCE_LIST_MAX_LIMIT}`)
      .default(RESOURCE_LIST_DEFAULT_LIMIT),
    cursor: z
      .string()
      .trim()
      .min(1, "Cursor must not be empty")
      .max(
        RESOURCE_CURSOR_MAX_LENGTH,
        `Cursor must be at most ${RESOURCE_CURSOR_MAX_LENGTH} characters`,
      )
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.savedFrom && data.savedTo && data.savedFrom > data.savedTo) {
      ctx.addIssue({
        code: "custom",
        path: ["savedTo"],
        message: "End date must not be earlier than start date.",
      });
    }
    if (data.q !== undefined && Buffer.byteLength(data.q, "utf8") > SEARCH_QUERY_MAX_BYTES * 2) {
      ctx.addIssue({
        code: "custom",
        path: ["q"],
        message: `Search query must be ${SEARCH_QUERY_MAX_BYTES} UTF-8 bytes or fewer.`,
      });
    }
  });

export type ListResourcesQuery = z.infer<typeof listResourcesQuerySchema>;

/**
 * Safe public summary representation of an owned resource (used by list endpoints).
 * `title` and `description` strictly map to user-authored columns (`user_title`,
 * `user_description`). Lists include `categoryId`, sorted `tagIds`, and `hasNote`
 * while intentionally omitting private `note` bodies (returned only on create/detail/PATCH).
 */
export const resourceSummarySchema = z.object({
  categoryId: z.uuid().nullable(),
  tagIds: z.array(z.uuid()),
  hasNote: z.boolean(),
  id: z.uuid(),
  originalUrl: z.string(),
  normalisedUrl: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  isFavourite: z.boolean(),
  status: resourceStatusSchema,
  progressStatus: resourceProgressStatusSchema,
  reviewedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  processingStatus: resourceProcessingStatusSchema,
  archivedAt: z.string().nullable(),
  version: z.number().int().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  extraction: extractionSummarySchema,
  activeReminder: reminderSummarySchema.nullable(),
});

export const resourceResponseSchema = resourceSummarySchema.extend({
  note: z.string().nullable(),
  extraction: extractionDetailSchema,
});
export type ResourceResponse = z.infer<typeof resourceResponseSchema>;

export const resourceListResponseSchema = z.object({
  items: z.array(resourceSummarySchema),
  nextCursor: z.string().nullable(),
});

export type ResourceListResponse = z.infer<typeof resourceListResponseSchema>;

export const resourceConflictResponseSchema = z.object({
  error: z.object({
    code: z.enum(["RESOURCE_DUPLICATE", "RESOURCE_VERSION_CONFLICT", "SESSION_CONTEXT_MISMATCH"]),
    message: z.string().min(1),
    existingResourceId: z.uuid().optional(),
  }),
  requestId: z.string().min(1),
});

export type ResourceConflictResponse = z.infer<typeof resourceConflictResponseSchema>;
