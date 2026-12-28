import type { RelatedMatchReason } from "@saved-resources/shared/intelligence";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { captureExpectedAuthContext } from "../../api.js";
import { useAuth } from "../../auth-hooks.js";
import { describeQueryError } from "../../lib/data-hooks.js";
import { queryKeys } from "../../lib/query-keys.js";
import { ApiRequestError, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { invalidateRelatedResources } from "../../lib/related-invalidation.js";
import {
  getHostnameLabel,
  getResourceDisplayTitle,
  resourcesApi,
  type ExtractionStatus,
} from "../../lib/resources-api.js";
import { Link } from "../../router.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { Skeleton } from "../ui/Skeleton.js";

function formatReasonLabel(reason: RelatedMatchReason, sharedTagCount: number): string {
  switch (reason) {
    case "shared_tags":
      return sharedTagCount === 1 ? "1 shared tag" : `${sharedTagCount} shared tags`;
    case "same_category":
      return "Same category";
    case "same_domain":
      return "Same site";
    case "shared_keywords":
      return "Shared keywords";
  }
}

export function RelatedResourcesPanel({
  resourceId,
  enabled,
  extractionStatus,
}: {
  resourceId: string;
  enabled: boolean;
  /** Optional extraction lifecycle status so completing extraction refreshes suggestions once. */
  extractionStatus?: ExtractionStatus;
}) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const queryClient = useQueryClient();
  const userId = account?.user.id ?? "";
  const sessionId = account?.session.id ?? "";
  const prevExtractionRef = useRef<{ resourceId: string; status: ExtractionStatus | undefined }>({
    resourceId,
    status: extractionStatus,
  });

  // Refresh all owner-scoped suggestion lists once when an in-flight extraction completes
  // (the updated resource may appear as a candidate for other cached source resources too).
  useEffect(() => {
    const prev = prevExtractionRef.current;
    prevExtractionRef.current = { resourceId, status: extractionStatus };
    if (
      prev.resourceId === resourceId &&
      prev.status !== extractionStatus &&
      (prev.status === "queued" || prev.status === "processing") &&
      (extractionStatus === "extracted" || extractionStatus === "limited")
    ) {
      void invalidateRelatedResources(queryClient, userId);
    }
  }, [extractionStatus, queryClient, resourceId, userId]);

  const relatedQuery = useQuery({
    queryKey: queryKeys.relatedResources(userId, resourceId),
    enabled: enabled && Boolean(userId) && Boolean(resourceId),
    retry: (failureCount, error) => {
      if (error instanceof DOMException && error.name === "AbortError") {
        return false;
      }
      if (error instanceof ApiRequestError) {
        if (
          error.status === 400 ||
          error.status === 401 ||
          error.status === 403 ||
          error.status === 404 ||
          error.status === 409 ||
          error.status === 429 ||
          error.errorCode === "INVALID_RESPONSE" ||
          error.errorCode === "REQUEST_ABORTED" ||
          error.errorCode === "STALE_SESSION_CONTEXT"
        ) {
          return false;
        }
      }
      return failureCount < 1;
    },
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const capturedUser = userId;
      const capturedSession = sessionId;
      const authContext =
        captureExpectedAuthContext() ??
        (capturedUser && capturedSession
          ? { userId: capturedUser, sessionId: capturedSession, generation: capturedGen }
          : null);
      const result = await resourcesApi.getRelatedResources(resourceId, 5, signal, authContext);
      if (signal.aborted || result.aborted) {
        throw new DOMException(result.message || "Request was cancelled.", "AbortError");
      }
      // Check originating session BEFORE acting on either failed or successful responses.
      if (!isCurrentSession(capturedGen, capturedUser, capturedSession)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!result.ok || !result.data) {
        const apiError = new ApiRequestError(result, "Unable to load related saved links.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return result.data;
    },
  });

  const isCancelledError =
    (relatedQuery.error instanceof DOMException && relatedQuery.error.name === "AbortError") ||
    (relatedQuery.error instanceof ApiRequestError &&
      (relatedQuery.error.errorCode === "REQUEST_ABORTED" ||
        relatedQuery.error.errorCode === "STALE_SESSION_CONTEXT"));

  return (
    <section
      aria-labelledby="related-resources-heading"
      className="min-w-0 rounded-2xl border border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.08)] sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="related-resources-heading" className="text-base font-semibold text-ink">
          Related in your library
        </h2>
        <span className="text-xs text-ink-secondary">
          Matched locally by category, tags, site, and keywords (no external AI)
        </span>
      </div>

      {relatedQuery.isLoading || (relatedQuery.isError && isCancelledError) ? (
        <div
          className="mt-4 space-y-2.5"
          role="status"
          aria-busy="true"
          aria-label="Loading related links"
        >
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : relatedQuery.isError ? (
        <div className="mt-4">
          <Alert tone="error" title="Could not load related links">
            {describeQueryError(relatedQuery.error, "Unable to load related saved links.")}
          </Alert>
        </div>
      ) : !relatedQuery.data || relatedQuery.data.items.length === 0 ? (
        <p className="mt-3 text-sm text-ink-secondary">
          No closely related active links found yet. Add tags or a category to improve local
          suggestions.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {relatedQuery.data.items.map((item) => (
            <li key={item.id} className="min-w-0 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/app/resources/${item.id}`}
                    className="block text-sm font-medium break-words text-ink [overflow-wrap:anywhere] hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    {getResourceDisplayTitle(item)}
                  </Link>
                  <p className="truncate text-xs text-ink-secondary">
                    {getHostnameLabel(item.normalisedUrl)}
                  </p>
                </div>
                <div className="flex min-w-0 flex-wrap gap-1.5 sm:max-w-[55%] sm:shrink-0 sm:justify-end">
                  {item.matchReasons.map((reason) => (
                    <Badge key={reason} tone="neutral">
                      {formatReasonLabel(reason, item.sharedTagCount)}
                    </Badge>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
