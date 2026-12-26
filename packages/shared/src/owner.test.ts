import { describe, expect, it } from "vitest";
import {
  OWNER_USERS_DEFAULT_LIMIT,
  OWNER_USERS_MAX_LIMIT,
  ownerOverviewResponseSchema,
  ownerUsersQuerySchema,
  ownerUsersResponseSchema,
} from "./owner.js";

describe("Stage 17.1 owner shared schemas", () => {
  it("validates overview response strictly and rejects unexpected keys", () => {
    const valid = {
      totalUsers: 12,
      verifiedUsers: 9,
      unverifiedUsers: 3,
      newLast7Days: 4,
      newLast30Days: 10,
      asOf: "2026-12-26T12:00:00.000Z",
    };
    expect(ownerOverviewResponseSchema.safeParse(valid).success).toBe(true);
    expect(ownerOverviewResponseSchema.safeParse({ ...valid, extra: "no" }).success).toBe(false);
    expect(ownerOverviewResponseSchema.safeParse({ ...valid, totalUsers: -1 }).success).toBe(false);
  });

  it("applies default and bounded pagination limits and rejects unknown query params", () => {
    expect(ownerUsersQuerySchema.parse({})).toEqual({ limit: OWNER_USERS_DEFAULT_LIMIT });
    expect(ownerUsersQuerySchema.parse({ limit: String(OWNER_USERS_MAX_LIMIT) })).toEqual({
      limit: OWNER_USERS_MAX_LIMIT,
    });
    expect(ownerUsersQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ownerUsersQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(ownerUsersQuerySchema.safeParse({ email: "x@example.invalid" }).success).toBe(false);
    expect(ownerUsersQuerySchema.safeParse({ cursor: "not valid base64!" }).success).toBe(false);
  });

  it("validates users response strictly and rejects extra user profile fields", () => {
    const valid = {
      users: [
        {
          id: "u-1",
          email: "synthetic@example.invalid",
          emailVerified: true,
          createdAt: "2026-12-26T12:00:00.000Z",
        },
      ],
      nextCursor: null,
      hasMore: false,
    };
    expect(ownerUsersResponseSchema.safeParse(valid).success).toBe(true);
    expect(
      ownerUsersResponseSchema.safeParse({
        ...valid,
        users: [{ ...valid.users[0], password: "nope" }],
      }).success,
    ).toBe(false);
    expect(
      ownerUsersResponseSchema.safeParse({
        ...valid,
        users: [{ ...valid.users[0], name: "Hidden Name" }],
      }).success,
    ).toBe(false);
  });
});
