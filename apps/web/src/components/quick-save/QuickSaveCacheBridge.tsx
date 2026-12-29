import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useAuth } from "../../auth-hooks.js";
import { invalidateDashboard } from "../../lib/dashboard-invalidation.js";
import { queryKeys } from "../../lib/query-keys.js";
import { invalidateRelatedResources } from "../../lib/related-invalidation.js";
import { useQuickSaveBridge } from "./quick-save-context.js";

/**
 * Rendered inside `ProtectedShell`'s single `UserQueryProvider` to connect the
 * lazy floating Quick Save panel to the live session-scoped React Query cache.
 */
export function QuickSaveCacheBridge({ sessionKey }: { sessionKey: string }) {
  const queryClient = useQueryClient();
  const { isCurrentSession } = useAuth();
  const { registerCacheInvalidator, unregisterCacheInvalidator } = useQuickSaveBridge();
  const tokenRef = useRef<symbol>(Symbol("quick-save-cache-bridge"));
  const isCurrentSessionRef = useRef(isCurrentSession);

  useEffect(() => {
    isCurrentSessionRef.current = isCurrentSession;
  }, [isCurrentSession]);

  useEffect(() => {
    const token = tokenRef.current;
    registerCacheInvalidator(token, async (created, userId, capturedGen) => {
      if (!isCurrentSessionRef.current(capturedGen, userId)) return;
      void invalidateRelatedResources(queryClient, userId);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, created.id), created);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        invalidateDashboard(queryClient, userId),
        ...(created.activeReminder
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) })]
          : []),
      ]);
    });
    return () => {
      unregisterCacheInvalidator(token);
    };
  }, [queryClient, registerCacheInvalidator, unregisterCacheInvalidator, sessionKey]);

  return null;
}
