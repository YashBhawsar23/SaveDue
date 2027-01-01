import { z } from "zod";
import { isValidIanaTimezone } from "./auth-validation.js";
import {
  REMINDER_DISAMBIGUATIONS,
  REMINDER_LIMITS,
  REMINDER_SNOOZE_MODES,
  REMINDER_SOURCES,
  REMINDER_STATUSES,
  REMINDER_VIEWS,
  parseLocalDateParts,
  parseLocalTimeParts,
} from "./reminders.js";

export const resourceProgressStatusSchema = z.enum(["unreviewed", "reviewed", "completed"]);
export type ResourceProgressStatus = z.infer<typeof resourceProgressStatusSchema>;

export const reminderStatusSchema = z.enum(REMINDER_STATUSES);
export const reminderSourceSchema = z.enum(REMINDER_SOURCES);
export const reminderViewSchema = z.enum(REMINDER_VIEWS);
export const reminderDisambiguationSchema = z.enum(REMINDER_DISAMBIGUATIONS);
export const reminderSnoozeModeSchema = z.enum(REMINDER_SNOOZE_MODES);

const localDateSchema = z
  .string()
  .trim()
  .refine((v) => parseLocalDateParts(v) !== null, "Must be a valid YYYY-MM-DD calendar date.");

const localTimeSchema = z
  .string()
  .trim()
  .refine((v) => parseLocalTimeParts(v) !== null, "Must be a valid 24-hour time (HH:mm).");

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => isValidIanaTimezone(v), "Must be a valid IANA timezone identifier.");

export const aiDeadlineProvenanceSchema = z
  .object({
    enrichmentId: z.uuid("Must be a valid UUID"),
    extractionGeneration: z.number().int().min(1),
    deadlineIndex: z.number().int().min(0).max(2),
    expectedDecision: z.enum(["accepted", "corrected"]),
    expectedDateIso: localDateSchema.nullable(),
  })
  .strict();

export type AiDeadlineProvenanceInput = z.infer<typeof aiDeadlineProvenanceSchema>;

export const reminderScheduleInputSchema = z
  .object({
    localDate: localDateSchema,
    localTime: localTimeSchema,
    expectedTimezone: timezoneSchema,
    disambiguation: reminderDisambiguationSchema.optional(),
    expectedOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  })
  .strict();

export type ReminderScheduleInput = z.infer<typeof reminderScheduleInputSchema>;

export const createReminderRequestSchema = reminderScheduleInputSchema
  .extend({
    aiProvenance: aiDeadlineProvenanceSchema.optional(),
  })
  .strict();

export type CreateReminderRequest = z.infer<typeof createReminderRequestSchema>;

export const updateReminderRequestSchema = reminderScheduleInputSchema
  .extend({
    reminderId: z.uuid("Must be a valid UUID"),
    expectedVersion: z.number().int().min(1),
  })
  .strict();

export type UpdateReminderRequest = z.infer<typeof updateReminderRequestSchema>;

export const snoozeReminderRequestSchema = z
  .object({
    reminderId: z.uuid("Must be a valid UUID"),
    expectedVersion: z.number().int().min(1),
    mode: reminderSnoozeModeSchema,
    localDate: localDateSchema.optional(),
    localTime: localTimeSchema.optional(),
    expectedTimezone: timezoneSchema.optional(),
    disambiguation: reminderDisambiguationSchema.optional(),
    expectedOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.mode === "custom") {
      if (!data.localDate) {
        ctx.addIssue({
          code: "custom",
          path: ["localDate"],
          message: "Local date is required for custom snooze.",
        });
      }
      if (!data.localTime) {
        ctx.addIssue({
          code: "custom",
          path: ["localTime"],
          message: "Local time is required for custom snooze.",
        });
      }
      if (!data.expectedTimezone) {
        ctx.addIssue({
          code: "custom",
          path: ["expectedTimezone"],
          message: "expectedTimezone is required for custom snooze.",
        });
      }
    } else if (data.mode === "tomorrow") {
      if (data.localDate !== undefined || data.localTime !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["mode"],
          message: "localDate and localTime may only be provided when mode is 'custom'.",
        });
      }
      if (!data.expectedTimezone) {
        ctx.addIssue({
          code: "custom",
          path: ["expectedTimezone"],
          message: "expectedTimezone is required for tomorrow snooze.",
        });
      }
    } else {
      if (data.localDate !== undefined || data.localTime !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["mode"],
          message: "localDate and localTime may only be provided when mode is 'custom'.",
        });
      }
      if (
        data.expectedTimezone !== undefined ||
        data.disambiguation !== undefined ||
        data.expectedOffsetMinutes !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["expectedTimezone"],
          message: "Relative duration snoozes must not include timezone or DST parameters.",
        });
      }
    }
  });

export type SnoozeReminderRequest = z.infer<typeof snoozeReminderRequestSchema>;

export const reminderActionRequestSchema = z
  .object({
    reminderId: z.uuid("Must be a valid UUID"),
    expectedVersion: z.number().int().min(1),
  })
  .strict();

export type ReminderActionRequest = z.infer<typeof reminderActionRequestSchema>;

export const listRemindersQuerySchema = z
  .object({
    view: reminderViewSchema.default("upcoming"),
    limit: z.coerce
      .number()
      .int("Must be an integer")
      .min(1, "Must be at least 1")
      .max(REMINDER_LIMITS.LIST_MAX_LIMIT, `Must be at most ${REMINDER_LIMITS.LIST_MAX_LIMIT}`)
      .default(REMINDER_LIMITS.LIST_DEFAULT_LIMIT),
    cursor: z
      .string()
      .trim()
      .min(1, "Cursor must not be empty")
      .max(
        REMINDER_LIMITS.CURSOR_MAX_LENGTH,
        `Cursor must be at most ${REMINDER_LIMITS.CURSOR_MAX_LENGTH} characters`,
      )
      .optional(),
  })
  .strict();

export type ListRemindersQuery = z.infer<typeof listRemindersQuerySchema>;

export const reminderSummarySchema = z.object({
  id: z.uuid(),
  resourceId: z.uuid(),
  dueAt: z.string(),
  scheduledTimezone: z.string(),
  status: reminderStatusSchema,
  isOverdue: z.boolean(),
  version: z.number().int().min(1),
  source: reminderSourceSchema,
  sourceEnrichmentId: z.uuid().nullable(),
  sourceExtractionGeneration: z.number().int().min(1).nullable(),
  sourceDeadlineIndex: z.number().int().min(0).max(2).nullable(),
  sourceDeadlineDecision: z.enum(["accepted", "corrected"]).nullable(),
  sourceDeadlineDateIso: z.string().nullable(),
  sourceDeadlineLabel: z.string().nullable(),
  completedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ReminderResponse = z.infer<typeof reminderSummarySchema>;

export const resourceReminderResponseSchema = z.object({
  reminder: reminderSummarySchema.nullable(),
  accountTimezone: z.string(),
});

export const reminderListItemSchema = reminderSummarySchema.extend({
  resource: z.object({
    id: z.uuid(),
    title: z.string().nullable(),
    extractedTitle: z.string().nullable().optional(),
    originalUrl: z.string(),
    normalisedUrl: z.string(),
    status: z.enum(["active", "archived"]),
    progressStatus: resourceProgressStatusSchema,
    isFavourite: z.boolean(),
    categoryId: z.uuid().nullable(),
    version: z.number().int().min(1),
  }),
});

export type ReminderListItem = z.infer<typeof reminderListItemSchema>;

export const reminderListResponseSchema = z.object({
  view: reminderViewSchema,
  accountTimezone: z.string(),
  serverTime: z.string(),
  items: z.array(reminderListItemSchema),
  nextCursor: z.string().nullable(),
});

export const ambiguousTimeCandidateSchema = z.object({
  occurrence: reminderDisambiguationSchema,
  utcIso: z.string(),
  offsetMinutes: z.number().int(),
  offsetLabel: z.string(),
});

export const reminderValidationErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    candidates: z.array(ambiguousTimeCandidateSchema).optional(),
    accountTimezone: z.string().optional(),
  }),
  requestId: z.string().min(1),
});
