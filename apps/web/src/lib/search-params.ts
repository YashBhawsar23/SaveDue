import {
  DEFAULT_RESOURCE_SORT,
  SEARCH_TAG_FILTER_MAX,
  UNCATEGORISED_FILTER_VALUE,
  isValidCalendarDate,
  isValidResourceSort,
  isValidUuid,
  normalizeSearchQuery,
  type ResourceSort,
} from "@saved-resources/shared/search-validation";
import type { ResourceStatus } from "./resources-api.js";

/**
 * Derives an opaque, non-reversible client-side history scope marker for a
 * specific authenticated session (`userId` + `sessionId`).
 *
 * Security & privacy note:
 * - Used solely for client-side history state isolation (never authentication).
 * - Contains zero raw session tokens, user IDs, session IDs, or search text.
 * - Survives page refresh in the same session, and changes on account switch
 *   or same-user re-login (new `session.id`).
 */
export function deriveClientSearchScope(userId: string, sessionId: string): string {
  const input = `sr-scope-v1:${userId}:${sessionId}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `s_${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export interface LibrarySearchState {
  q: string;
  categoryId: string | null;
  tagIds: string[];
  status: ResourceStatus | null;
  isFavourite: boolean | null;
  savedFrom: string | null;
  savedTo: string | null;
  sort: ResourceSort;
}

export const EMPTY_LIBRARY_SEARCH_STATE: LibrarySearchState = {
  q: "",
  categoryId: null,
  tagIds: [],
  status: null,
  isFavourite: null,
  savedFrom: null,
  savedTo: null,
  sort: DEFAULT_RESOURCE_SORT,
};

/**
 * Safely parses Library URL query parameters.
 * Malformed or unknown parameters are ignored/normalised rather than crashing.
 * Raw pagination cursors are NEVER read from or written to browser URLs.
 */
export function parseLibrarySearchState(search: string): LibrarySearchState {
  const params = new URLSearchParams(search);

  let q = "";
  const rawQ = params.get("q");
  if (rawQ !== null) {
    const parsed = normalizeSearchQuery(rawQ);
    if (parsed.valid) q = parsed.normalized;
  }

  let categoryId: string | null = null;
  const rawCat = params.get("categoryId")?.trim();
  if (rawCat) {
    if (rawCat === UNCATEGORISED_FILTER_VALUE) {
      categoryId = UNCATEGORISED_FILTER_VALUE;
    } else if (isValidUuid(rawCat)) {
      categoryId = rawCat.toLowerCase();
    }
  }

  let tagIds: string[] = [];
  const rawTags = params.get("tagIds");
  if (rawTags) {
    // Parse valid UUID tokens individually and cap to `SEARCH_TAG_FILTER_MAX` so
    // an oversized list never silently discards all valid selected tags.
    const unique = new Set<string>();
    for (const part of rawTags.split(",")) {
      const trimmed = part.trim();
      if (isValidUuid(trimmed)) {
        unique.add(trimmed.toLowerCase());
      }
    }
    if (unique.size > 0) {
      tagIds = Array.from(unique).sort().slice(0, SEARCH_TAG_FILTER_MAX);
    }
  }

  let status: ResourceStatus | null = null;
  const rawStatus = params.get("status");
  if (rawStatus === "active" || rawStatus === "archived") {
    status = rawStatus;
  }

  let isFavourite: boolean | null = null;
  const rawFav = params.get("isFavourite");
  if (rawFav === "true") isFavourite = true;
  else if (rawFav === "false") isFavourite = false;

  let savedFrom: string | null = null;
  const rawFrom = params.get("savedFrom")?.trim();
  if (rawFrom && isValidCalendarDate(rawFrom)) {
    savedFrom = rawFrom;
  }

  let savedTo: string | null = null;
  const rawTo = params.get("savedTo")?.trim();
  if (rawTo && isValidCalendarDate(rawTo)) {
    savedTo = rawTo;
  }

  // Drop reversed ranges defensively when restoring malformed URLs.
  if (savedFrom && savedTo && savedFrom > savedTo) {
    savedFrom = null;
    savedTo = null;
  }

  let sort: ResourceSort = DEFAULT_RESOURCE_SORT;
  const rawSort = params.get("sort");
  if (rawSort && isValidResourceSort(rawSort)) {
    sort = rawSort;
  }

  return { q, categoryId, tagIds, status, isFavourite, savedFrom, savedTo, sort };
}

/**
 * Serialises committed search/filter/sort state into a clean canonical query string.
 * Omits empty values and default sort. Never includes cursors.
 */
export function serializeLibrarySearchState(state: LibrarySearchState): string {
  const params = new URLSearchParams();
  if (state.q.trim().length > 0) params.set("q", state.q.trim());
  if (state.categoryId) params.set("categoryId", state.categoryId);
  if (state.tagIds.length > 0) params.set("tagIds", [...state.tagIds].sort().join(","));
  if (state.status) params.set("status", state.status);
  if (state.isFavourite !== null) params.set("isFavourite", String(state.isFavourite));
  if (state.savedFrom) params.set("savedFrom", state.savedFrom);
  if (state.savedTo) params.set("savedTo", state.savedTo);
  if (state.sort !== DEFAULT_RESOURCE_SORT) params.set("sort", state.sort);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function canonicalSearchCacheKey(state: LibrarySearchState): string {
  return JSON.stringify([
    state.q,
    state.categoryId,
    [...state.tagIds].sort(),
    state.status,
    state.isFavourite,
    state.savedFrom,
    state.savedTo,
    state.sort,
  ]);
}

export function hasActiveSearchOrFilters(state: LibrarySearchState): boolean {
  return Boolean(
    state.q.length > 0 ||
    state.categoryId !== null ||
    state.tagIds.length > 0 ||
    state.status !== null ||
    state.isFavourite !== null ||
    state.savedFrom !== null ||
    state.savedTo !== null,
  );
}

export function countActiveFilters(state: LibrarySearchState): number {
  let count = 0;
  if (state.categoryId !== null) count += 1;
  count += state.tagIds.length;
  if (state.status !== null) count += 1;
  if (state.isFavourite !== null) count += 1;
  if (state.savedFrom !== null || state.savedTo !== null) count += 1;
  return count;
}

export const SORT_LABELS: Record<ResourceSort, string> = {
  newest: "Newest saved",
  oldest: "Oldest saved",
  updated: "Recently updated",
  "title-asc": "Title A–Z",
  "title-desc": "Title Z–A",
  "reminder-asc": "Upcoming reminder",
};
