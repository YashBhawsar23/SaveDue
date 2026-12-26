import { z } from "zod";

export const OWNER_USERS_DEFAULT_LIMIT = 25;
export const OWNER_USERS_MAX_LIMIT = 100;
export const OWNER_USERS_MAX_CURSOR_LENGTH = 512;

/**
 * Aggregate registration counts computed from a single consistent UTC snapshot.
 */
export const ownerOverviewResponseSchema = z
  .object({
    totalUsers: z.number().int().min(0),
    verifiedUsers: z.number().int().min(0),
    unverifiedUsers: z.number().int().min(0),
    newLast7Days: z.number().int().min(0),
    newLast30Days: z.number().int().min(0),
    asOf: z.string().datetime(),
  })
  .strict();

export type OwnerOverviewResponse = z.infer<typeof ownerOverviewResponseSchema>;

/**
 * Strictly bounded query parameters for `GET /api/owner/users`.
 * Rejects unknown query parameters (never accepts email search or sorting overrides).
 */
export const ownerUsersQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int("limit must be an integer")
      .min(1, "limit must be at least 1")
      .max(OWNER_USERS_MAX_LIMIT, `limit must be at most ${OWNER_USERS_MAX_LIMIT}`)
      .default(OWNER_USERS_DEFAULT_LIMIT),
    cursor: z
      .string()
      .trim()
      .min(1, "cursor must not be empty")
      .max(OWNER_USERS_MAX_CURSOR_LENGTH, "cursor is invalid")
      .regex(/^[A-Za-z0-9_-]+$/, "cursor is invalid")
      .optional(),
  })
  .strict();

export type OwnerUsersQuery = z.infer<typeof ownerUsersQuerySchema>;

/**
 * Minimal account directory entry permitted for owner visibility.
 * `id` is exposed solely for stable keyset identity and React keys.
 */
export const ownerUserItemSchema = z
  .object({
    id: z.string().min(1).max(128),
    email: z.string().min(3).max(254),
    emailVerified: z.boolean(),
    createdAt: z.string().datetime(),
  })
  .strict();

export type OwnerUserItem = z.infer<typeof ownerUserItemSchema>;

export const ownerUsersResponseSchema = z
  .object({
    users: z.array(ownerUserItemSchema),
    nextCursor: z.string().min(1).max(OWNER_USERS_MAX_CURSOR_LENGTH).nullable(),
    hasMore: z.boolean(),
  })
  .strict();

export type OwnerUsersResponse = z.infer<typeof ownerUsersResponseSchema>;
