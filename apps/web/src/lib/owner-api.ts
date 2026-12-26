import type {
  OwnerOverviewResponse,
  OwnerUserItem,
  OwnerUsersResponse,
} from "@saved-resources/shared";
import { requestJson, type ApiResult } from "../api.js";

/**
 * Tracks whether the server has confirmed `isOwner === true` for the active session.
 * Every transition (including `true -> false` revocation on the same account/session)
 * bumps `ownerCapabilityGeneration` so in-flight or delayed owner responses are discarded.
 */
let ownerCapabilityActive = false;
let ownerCapabilityGeneration = 0;

export function setOwnerCapabilityActive(active: boolean): number {
  if (active !== ownerCapabilityActive) {
    ownerCapabilityActive = active;
    ownerCapabilityGeneration += 1;
  }
  return ownerCapabilityGeneration;
}

export function getOwnerCapabilityGeneration(): number {
  return ownerCapabilityGeneration;
}

export function isOwnerCapabilityActive(expectedOwnerGeneration?: number): boolean {
  if (!ownerCapabilityActive) return false;
  if (
    expectedOwnerGeneration !== undefined &&
    expectedOwnerGeneration !== ownerCapabilityGeneration
  ) {
    return false;
  }
  return true;
}

function makeRevokedResult<T>(): ApiResult<T> {
  return {
    ok: false,
    status: 0,
    errorCode: "OWNER_CAPABILITY_REVOKED",
    aborted: true,
    message: "Owner access is no longer active for this session.",
  };
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isIsoDateString(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  return Number.isFinite(Date.parse(value));
}

export function isOwnerOverviewResponse(value: unknown): value is OwnerOverviewResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 6) return false;
  return (
    isNonNegativeInt(obj.totalUsers) &&
    isNonNegativeInt(obj.verifiedUsers) &&
    isNonNegativeInt(obj.unverifiedUsers) &&
    isNonNegativeInt(obj.newLast7Days) &&
    isNonNegativeInt(obj.newLast30Days) &&
    isIsoDateString(obj.asOf)
  );
}

function isOwnerUserItem(value: unknown): value is OwnerUserItem {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 4) return false;
  return (
    typeof obj.id === "string" &&
    obj.id.length > 0 &&
    obj.id.length <= 128 &&
    typeof obj.email === "string" &&
    obj.email.length >= 3 &&
    obj.email.length <= 254 &&
    typeof obj.emailVerified === "boolean" &&
    isIsoDateString(obj.createdAt)
  );
}

export function isOwnerUsersResponse(value: unknown): value is OwnerUsersResponse {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 3) return false;
  return (
    Array.isArray(obj.users) &&
    obj.users.every(isOwnerUserItem) &&
    (obj.nextCursor === null ||
      (typeof obj.nextCursor === "string" && obj.nextCursor.length > 0)) &&
    typeof obj.hasMore === "boolean"
  );
}

export const ownerApi = {
  async getOverview(
    signal?: AbortSignal,
    expectedGeneration?: number,
    expectedOwnerGeneration?: number,
  ): Promise<ApiResult<OwnerOverviewResponse>> {
    if (
      expectedOwnerGeneration !== undefined &&
      !isOwnerCapabilityActive(expectedOwnerGeneration)
    ) {
      return makeRevokedResult();
    }
    const res = await requestJson<OwnerOverviewResponse>("/api/owner/overview", {
      method: "GET",
      validate: isOwnerOverviewResponse,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
      ...(signal ? { signal } : {}),
    });
    if (
      expectedOwnerGeneration !== undefined &&
      !isOwnerCapabilityActive(expectedOwnerGeneration)
    ) {
      return makeRevokedResult();
    }
    return res;
  },
  async listUsers(
    params: { limit?: number; cursor?: string | null },
    signal?: AbortSignal,
    expectedGeneration?: number,
    expectedOwnerGeneration?: number,
  ): Promise<ApiResult<OwnerUsersResponse>> {
    if (
      expectedOwnerGeneration !== undefined &&
      !isOwnerCapabilityActive(expectedOwnerGeneration)
    ) {
      return makeRevokedResult();
    }
    const query = new URLSearchParams();
    if (params.limit !== undefined) {
      query.set("limit", String(params.limit));
    }
    if (params.cursor) {
      query.set("cursor", params.cursor);
    }
    const qs = query.toString();
    const path = qs ? `/api/owner/users?${qs}` : "/api/owner/users";
    const res = await requestJson<OwnerUsersResponse>(path, {
      method: "GET",
      validate: isOwnerUsersResponse,
      ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
      ...(signal ? { signal } : {}),
    });
    if (
      expectedOwnerGeneration !== undefined &&
      !isOwnerCapabilityActive(expectedOwnerGeneration)
    ) {
      return makeRevokedResult();
    }
    return res;
  },
};
