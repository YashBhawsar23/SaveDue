import { isUuid, type Dictionary } from "@saved-resources/shared/organisation-validation";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { captureExpectedAuthContext } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import {
  DICTIONARY_PAGE_LIMIT,
  categoriesApi,
  tagsApi,
  type DictionaryItem,
} from "./organisation-api.js";
import { queryKeys } from "./query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "./query-utils.js";
import {
  EMPTY_LIBRARY_SEARCH_STATE,
  canonicalSearchCacheKey,
  type LibrarySearchState,
} from "./search-params.js";
import { RESOURCE_PAGE_LIMIT, resourcesApi } from "./resources-api.js";

const MAX_TARGETED_DICTIONARY_LOOKUPS = 20;

export function useResourcesInfinite(
  userId: string,
  searchState: LibrarySearchState = EMPTY_LIBRARY_SEARCH_STATE,
  options?: { enabled?: boolean },
) {
  const { sessionGeneration } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const cacheKey = canonicalSearchCacheKey(searchState);
  const query = useInfiniteQuery({
    queryKey: queryKeys.resourceSearchList(userId, cacheKey),
    enabled: options?.enabled ?? true,
    initialPageParam: null as string | null,
    // Bound cache growth across many distinct search/filter combinations.
    gcTime: 2 * 60_000,
    queryFn: async ({ pageParam, signal }) =>
      unwrapApiResult(
        await resourcesApi.list({
          limit: RESOURCE_PAGE_LIMIT,
          cursor: pageParam,
          q: searchState.q || undefined,
          categoryId: searchState.categoryId,
          tagIds: searchState.tagIds,
          status: searchState.status,
          isFavourite: searchState.isFavourite,
          savedFrom: searchState.savedFrom,
          savedTo: searchState.savedTo,
          sort: searchState.sort,
          signal,
          authContext: captureExpectedAuthContext(),
        }),
        "Unable to load your saved resources.",
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  useEffect(() => {
    if (query.error) handleAuthExpiry(query.error, sessionGeneration);
  }, [query.error, handleAuthExpiry, sessionGeneration]);

  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  return { ...query, items };
}

export function useResourceDetail(userId: string, resourceId: string, enabled = true) {
  const { sessionGeneration } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const query = useQuery({
    queryKey: queryKeys.resourceDetail(userId, resourceId),
    enabled,
    queryFn: async ({ signal }) =>
      unwrapApiResult(
        await resourcesApi.get(resourceId, signal, captureExpectedAuthContext()),
        "Unable to load this resource.",
      ),
  });

  useEffect(() => {
    if (query.error) handleAuthExpiry(query.error, sessionGeneration);
  }, [query.error, handleAuthExpiry, sessionGeneration]);

  return query;
}

export function useCategoriesInfinite(userId: string) {
  const { sessionGeneration } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const query = useInfiniteQuery({
    queryKey: queryKeys.categories(userId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      unwrapApiResult(
        await categoriesApi.list({
          limit: DICTIONARY_PAGE_LIMIT,
          cursor: pageParam,
          signal,
          authContext: captureExpectedAuthContext(),
        }),
        "Unable to load categories.",
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  useEffect(() => {
    if (query.error) handleAuthExpiry(query.error, sessionGeneration);
  }, [query.error, handleAuthExpiry, sessionGeneration]);

  const items = useMemo<DictionaryItem[]>(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  return { ...query, items, byId };
}

export function useTagsInfinite(userId: string) {
  const { sessionGeneration } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const query = useInfiniteQuery({
    queryKey: queryKeys.tags(userId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      unwrapApiResult(
        await tagsApi.list({
          limit: DICTIONARY_PAGE_LIMIT,
          cursor: pageParam,
          signal,
          authContext: captureExpectedAuthContext(),
        }),
        "Unable to load tags.",
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  useEffect(() => {
    if (query.error) handleAuthExpiry(query.error, sessionGeneration);
  }, [query.error, handleAuthExpiry, sessionGeneration]);

  const items = useMemo<DictionaryItem[]>(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  return { ...query, items, byId };
}

/**
 * Bounded, deduplicated targeted lookup for selected/assigned category or tag IDs
 * that live beyond the currently loaded dictionary page. Never runs across general
 * Library rows (no N+1).
 */
export function useMissingDictionaryEntries(
  userId: string,
  kind: Dictionary,
  assignedIds: string[],
  loadedById: Map<string, DictionaryItem>,
): Map<string, DictionaryItem> {
  const api = kind === "categories" ? categoriesApi : tagsApi;
  const missingIds = useMemo(() => {
    const unique = new Set<string>();
    for (const id of assignedIds) {
      if (id && isUuid(id) && !loadedById.has(id)) {
        unique.add(id);
        if (unique.size >= MAX_TARGETED_DICTIONARY_LOOKUPS) break;
      }
    }
    return Array.from(unique);
  }, [assignedIds, loadedById]);

  const results = useQueries({
    queries: missingIds.map((id) => ({
      queryKey: [userId, kind, "byId", id] as const,
      staleTime: 60_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await api.get(id, signal, captureExpectedAuthContext());
        if (!res.ok || !res.data) return null;
        return res.data;
      },
    })),
  });

  return useMemo(() => {
    const merged = new Map(loadedById);
    for (const result of results) {
      if (result.data) {
        merged.set(result.data.id, result.data);
      }
    }
    return merged;
  }, [loadedById, results]);
}

export function describeQueryError(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) {
    if (error.errorCode === "INVALID_RESPONSE" || error.errorCode === "READ_ERROR") {
      return error.message || "Received an unexpected response from the server.";
    }
    if (error.status === 429) {
      return error.retryAfterSeconds
        ? `Too many requests. Please wait about ${error.retryAfterSeconds} second(s) and try again.`
        : "Too many requests. Please wait a moment and try again.";
    }
    if (error.status === 503 || error.status === 502 || error.status === 504) {
      return "The service is temporarily unavailable. Please try again in a moment.";
    }
    return error.message || fallback;
  }
  return fallback;
}
