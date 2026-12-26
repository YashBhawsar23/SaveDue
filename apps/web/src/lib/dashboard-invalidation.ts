import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "./query-keys.js";

/**
 * Centralised dashboard cache invalidation helper so every existing mutation
 * keeps the owner-scoped dashboard snapshot consistent without redundant
 * network calls or stale cross-session state.
 */
export function invalidateDashboard(queryClient: QueryClient, userId: string): Promise<void> {
  if (!userId) return Promise.resolve();
  return queryClient.invalidateQueries({ queryKey: queryKeys.dashboard(userId) });
}
