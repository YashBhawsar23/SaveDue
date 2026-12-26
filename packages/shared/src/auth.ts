import { z } from "zod";
import {
  ACCOUNT_DELETE_CONFIRMATION,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_PASSWORD_LENGTH,
  MAX_TIMEZONE_LENGTH,
  MIN_PASSWORD_LENGTH,
  isValidIanaTimezone,
  normalizeEmail,
  validateDisplayName,
  validatePasswordPolicy,
} from "./auth-validation.js";

export const normalizedEmailSchema = z
  .string()
  .trim()
  .min(3, "Email address is required.")
  .max(MAX_EMAIL_LENGTH, `Email address must be at most ${MAX_EMAIL_LENGTH} characters.`)
  .email("Please enter a valid email address.")
  .transform(normalizeEmail);

export const displayNameSchema = z
  .string()
  .min(1, "Display name is required.")
  .max(
    MAX_DISPLAY_NAME_LENGTH,
    `Display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`,
  )
  .superRefine((value, ctx) => {
    const result = validateDisplayName(value);
    if (!result.valid) {
      ctx.addIssue({ code: "custom", message: result.error });
    }
  })
  .transform((value) => value.normalize("NFC").trim());

export const newPasswordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`)
  .max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`)
  .superRefine((value, ctx) => {
    const result = validatePasswordPolicy(value);
    if (!result.valid) {
      ctx.addIssue({ code: "custom", message: result.error });
    }
  });

export const timezoneSchema = z
  .string()
  .trim()
  .min(1, "Timezone is required.")
  .max(MAX_TIMEZONE_LENGTH, `Timezone must be at most ${MAX_TIMEZONE_LENGTH} characters.`)
  .refine(isValidIanaTimezone, "Please select a valid IANA timezone.");

export const updateProfileSchema = z
  .object({
    name: displayNameSchema.optional(),
    timezone: timezoneSchema.optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.timezone !== undefined, {
    message: "Provide at least one field to update (name or timezone).",
  });

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordRequestSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required.")
      .max(MAX_PASSWORD_LENGTH, "Invalid current password."),
    newPassword: newPasswordSchema,
  })
  .strict();

export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const deleteAccountRequestSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required.")
      .max(MAX_PASSWORD_LENGTH, "Invalid current password."),
    confirmation: z.literal(ACCOUNT_DELETE_CONFIRMATION, {
      error: `Type ${ACCOUNT_DELETE_CONFIRMATION} to confirm permanent account deletion.`,
    }),
  })
  .strict();

export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

export const userProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.string().email(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const userPreferencesSchema = z.object({
  timezone: z.string().min(1),
  updatedAt: z.string(),
});

export const safeSessionSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
  userAgent: z.string().nullable(),
  isCurrent: z.boolean(),
});

export type SafeSessionSummary = z.infer<typeof safeSessionSummarySchema>;

export const meResponseSchema = z.object({
  user: userProfileSchema,
  preferences: userPreferencesSchema,
  session: z.object({
    id: z.string().min(1),
    createdAt: z.string(),
    updatedAt: z.string(),
    expiresAt: z.string(),
  }),
  isOwner: z.boolean().optional(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

export const sessionListResponseSchema = z.object({
  sessions: z.array(safeSessionSummarySchema),
});

export type SessionListResponse = z.infer<typeof sessionListResponseSchema>;

export const sessionRevokeParamsSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});

export const simpleStatusResponseSchema = z.object({
  status: z.literal("ok"),
  notificationSent: z.boolean().optional(),
});

export const revokeOthersResponseSchema = z.object({
  status: z.literal("ok"),
  revokedCount: z.number().int().min(0),
});

export const deleteAccountResponseSchema = z.object({
  deleted: z.literal(true),
});
