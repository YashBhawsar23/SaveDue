import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "./query-keys.js";

/**
 * Centralised owner-scoped related-resource cache invalidation helper.
 *
 * - Invalidates only the given authenticated account's related-resource queries
 *   (never clears unrelated accounts' caches).
 * - Designed to be called non-blockingly (`void invalidateRelatedResources(...)`)
 *   so optional recommendation refreshes never stall primary mutation controls.
 */
export function invalidateRelatedResources(
  queryClient: QueryClient,
  userId: string,
  resourceId?: string,
): Promise<void> {
  if (!userId) return Promise.resolve();
  const queryKey = resourceId
    ? queryKeys.relatedResources(userId, resourceId)
    : queryKeys.relatedResourcesPrefix(userId);
  return queryClient.invalidateQueries({ queryKey });
}
