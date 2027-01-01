import { isUuid } from "@saved-resources/shared/organisation-validation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import {
  IconArchive,
  IconChevronLeft,
  IconEdit,
  IconExternalLink,
  IconRestore,
  IconStar,
  IconTrash,
} from "../components/ui/Icons.js";
import { ConfirmDialog } from "../components/ui/Modal.js";
import { Skeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import { useAuth } from "../auth-hooks.js";
import {
  describeQueryError,
  useCategoriesInfinite,
  useMissingDictionaryEntries,
  useResourceDetail,
  useTagsInfinite,
} from "../lib/data-hooks.js";
import {
  ApiRequestError,
  unwrapApiResult,
  unwrapVoidResult,
  useAuthExpiryRedirect,
} from "../lib/query-utils.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import {
  formatTimestamp,
  getHostnameLabel,
  getResourceDisplayTitle,
  getResourceHref,
  isResourceArchived,
  isSafeExternalHttpUrl,
  resolveResourceTitleMeta,
  resourcesApi,
  type ResourceProgressStatus,
  type ResourceStatus,
} from "../lib/resources-api.js";
import { Link } from "../router.js";
import { EnrichmentPanel } from "../components/resources/EnrichmentPanel.js";
import { RelatedResourcesPanel } from "../components/resources/RelatedResourcesPanel.js";
import { ResourceReminderCard } from "../components/resources/ResourceReminderCard.js";
import { useRouter } from "../router-hooks.js";

export function ResourceDetailPage({ resourceId }: { resourceId: string }) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const userTimezone = account?.preferences.timezone;
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const validId = isUuid(resourceId);
  const detailQuery = useResourceDetail(userId, resourceId, validId);
  const categoriesQuery = useCategoriesInfinite(userId);
  const tagsQuery = useTagsInfinite(userId);

  const categoryById = useMissingDictionaryEntries(
    userId,
    "categories",
    detailQuery.data?.categoryId ? [detailQuery.data.categoryId] : [],
    categoriesQuery.byId,
  );
  const tagById = useMissingDictionaryEntries(
    userId,
    "tags",
    detailQuery.data?.tagIds ?? [],
    tagsQuery.byId,
  );

  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [queryConsentSnapshot, setQueryConsentSnapshot] = useState<{
    resourceId: string;
    normalisedUrl: string;
    version: number;
    sessionGeneration: number;
  } | null>(null);
  const [showReadableText, setShowReadableText] = useState(false);
  const [pollState, setPollState] = useState<{ key: string; count: number; timedOut: boolean }>({
    key: "",
    count: 0,
    timedOut: false,
  });
  const pollKey = `${sessionGeneration}:${resourceId}`;
  const pollCount = pollState.key === pollKey ? pollState.count : 0;
  const pollTimedOut = pollState.key === pollKey ? pollState.timedOut : false;
  const MAX_EXTRACTION_POLLS = 20;
  const EXTRACTION_POLL_INTERVAL_MS = 3000;

  const extractStatus = detailQuery.data?.extraction.status;
  const isExtractionActive = extractStatus === "queued" || extractStatus === "processing";
  const { refetch: refetchDetail, isError: isDetailError } = detailQuery;

  // Bounded smart polling ONLY for the active resource detail view while queued/processing.
  useEffect(() => {
    if (!isExtractionActive || pollTimedOut || !validId || isDetailError) return;
    const capturedGen = sessionGeneration;
    const capturedKey = pollKey;
    const timer = setTimeout(() => {
      if (!isCurrentSession(capturedGen)) return;
      setPollState((prev) => {
        const nextCount = (prev.key === capturedKey ? prev.count : 0) + 1;
        return {
          key: capturedKey,
          count: nextCount,
          timedOut: nextCount >= MAX_EXTRACTION_POLLS,
        };
      });
      void refetchDetail();
    }, EXTRACTION_POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [
    isExtractionActive,
    pollTimedOut,
    pollCount,
    pollKey,
    validId,
    isDetailError,
    refetchDetail,
    sessionGeneration,
    isCurrentSession,
  ]);

  const isQueryConsentSnapshotValid =
    queryConsentSnapshot !== null &&
    detailQuery.data !== undefined &&
    queryConsentSnapshot.resourceId === resourceId &&
    queryConsentSnapshot.resourceId === detailQuery.data.id &&
    queryConsentSnapshot.normalisedUrl === detailQuery.data.normalisedUrl &&
    queryConsentSnapshot.version === detailQuery.data.version &&
    queryConsentSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(queryConsentSnapshot.sessionGeneration);

  const isQueryConsentSnapshotStaleSameContext =
    queryConsentSnapshot !== null &&
    !isQueryConsentSnapshotValid &&
    queryConsentSnapshot.resourceId === resourceId &&
    queryConsentSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(queryConsentSnapshot.sessionGeneration);

  const visibleActionError =
    actionError ??
    (isQueryConsentSnapshotStaleSameContext
      ? "This link changed while the confirmation dialog was open. Please review the updated link and confirm extraction again."
      : null);

  const extractMutation = useMutation({
    mutationFn: async (input: {
      resourceId: string;
      allowQueryParams: boolean;
      expectedUrl?: string;
      expectedVersion?: number;
      capturedGen: number;
    }) =>
      unwrapApiResult(
        await resourcesApi.requestExtraction(input.resourceId, {
          allowQueryParams: input.allowQueryParams,
          ...(input.expectedUrl !== undefined ? { expectedUrl: input.expectedUrl } : {}),
          ...(input.expectedVersion !== undefined
            ? { expectedVersion: input.expectedVersion }
            : {}),
        }),
        "Unable to request webpage extraction.",
      ),
    onMutate: () => {
      setActionError(null);
      setQueryConsentSnapshot(null);
    },
    onSuccess: async (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setPollState({ key: pollKey, count: 0, timedOut: false });
      queryClient.setQueryData(queryKeys.resourceDetail(userId, updated.id), updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Webpage extraction queued.", "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError(
          "This link changed in another tab before your request. The latest version has been loaded below.",
        );
        await refetchDetail();
        return;
      }
      setActionError(describeQueryError(error, "Unable to request webpage extraction."));
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (input: {
      patch: {
        isFavourite?: boolean;
        status?: ResourceStatus;
        progressStatus?: ResourceProgressStatus;
      };
      capturedGen: number;
    }) => {
      const current = detailQuery.data;
      if (!current) throw new Error("Resource not loaded.");
      return unwrapApiResult(
        await resourcesApi.update(current.id, {
          expectedVersion: current.version,
          ...input.patch,
        }),
        "Unable to update this link.",
      );
    },
    onMutate: () => setActionError(null),
    onSuccess: async (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      void invalidateRelatedResources(queryClient, userId);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, updated.id), updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      if (vars.patch.isFavourite !== undefined) {
        toast.push(
          updated.isFavourite ? "Added to favourites." : "Removed from favourites.",
          "success",
        );
      } else if (vars.patch.status !== undefined) {
        toast.push(isResourceArchived(updated) ? "Link archived." : "Link restored.", "success");
      } else if (vars.patch.progressStatus !== undefined) {
        toast.push(
          updated.progressStatus === "completed"
            ? "Link marked as completed."
            : updated.progressStatus === "reviewed"
              ? "Link marked as reviewed."
              : "Link returned to unreviewed.",
          "success",
        );
      }
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError(
          "This link was updated elsewhere. The latest version has been loaded below.",
        );
        await detailQuery.refetch();
        return;
      }
      setActionError(describeQueryError(error, "Unable to update this link."));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (_capturedGen: number) =>
      unwrapVoidResult(await resourcesApi.delete(resourceId), "Unable to delete this link."),
    onSuccess: async (_data, capturedGen) => {
      if (!isCurrentSession(capturedGen)) return;
      void invalidateRelatedResources(queryClient, userId);
      queryClient.removeQueries({ queryKey: queryKeys.resourceDetail(userId, resourceId) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(capturedGen)) return;
      toast.push("Link deleted.", "success");
      navigate("/app", { replace: true });
    },
    onError: (error, capturedGen) => {
      if (!isCurrentSession(capturedGen)) return;
      if (handleAuthExpiry(error, capturedGen)) return;
      setConfirmDelete(false);
      setActionError(describeQueryError(error, "Unable to delete this link."));
    },
  });

  if (!validId) {
    return (
      <div className="mx-auto max-w-2xl">
        <EmptyState
          title="Link not found"
          description="The requested link address is not valid or no longer exists."
          action={
            <Link to="/app" className={buttonClassName({ variant: "primary" })}>
              Back to Library
            </Link>
          }
        />
      </div>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Loading saved link"
        className="mx-auto max-w-3xl space-y-5"
      >
        <Skeleton className="h-4 w-28" />
        <div className="space-y-3 rounded-xl border border-border bg-surface p-6">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-20 w-full" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError) {
    const isNotFound =
      detailQuery.error instanceof ApiRequestError && detailQuery.error.status === 404;
    if (isNotFound) {
      return (
        <div className="mx-auto max-w-2xl">
          <EmptyState
            title="Link not found"
            description="This saved link does not exist or may have been deleted."
            action={
              <Link to="/app" className={buttonClassName({ variant: "primary" })}>
                Back to Library
              </Link>
            }
          />
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <Alert tone="error" title="Could not load link">
          <p>{describeQueryError(detailQuery.error, "Unable to load this link.")}</p>
          <div className="mt-3 flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => void detailQuery.refetch()}>
              Retry
            </Button>
            <Link to="/app" className={buttonClassName({ variant: "ghost", size: "sm" })}>
              Back to Library
            </Link>
          </div>
        </Alert>
      </div>
    );
  }

  const resource = detailQuery.data;
  if (!resource) return null;

  const href = getResourceHref(resource);
  const archived = isResourceArchived(resource);
  const displayTitle = getResourceDisplayTitle(resource);
  const titleMeta = resolveResourceTitleMeta(resource);
  const safeUrl = isSafeExternalHttpUrl(href);
  const categoryName = resource.categoryId
    ? categoryById.get(resource.categoryId)?.name
    : undefined;
  const tagItems = resource.tagIds
    .map((id) => tagById.get(id))
    .filter((t): t is NonNullable<typeof t> => t !== undefined);
  const missingTagCount = resource.tagIds.length - tagItems.length;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          to="/app"
          className="inline-flex items-center gap-1 rounded text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <IconChevronLeft />
          <span>Back to Library</span>
        </Link>
      </div>

      {visibleActionError ? (
        <Alert tone="error">
          <p>{visibleActionError}</p>
        </Alert>
      ) : null}

      <article className="space-y-6 rounded-2xl border border-ink/20 bg-surface p-5 shadow-[4px_4px_0_0_rgba(33,25,21,0.08)] sm:p-7">
        <header className="space-y-3 border-b border-border pb-5">
          <div className="flex flex-wrap items-center gap-2">
            {resource.isFavourite ? <Badge tone="star">Favourite</Badge> : null}
            {archived ? <Badge tone="warning">Archived</Badge> : null}
            {resource.progressStatus === "reviewed" ? (
              <Badge tone="accent">Reviewed</Badge>
            ) : resource.progressStatus === "completed" ? (
              <Badge tone="success">Completed</Badge>
            ) : null}
            {resource.categoryId ? (
              <Badge tone="accent">{categoryName ?? "Assigned category"}</Badge>
            ) : null}
          </div>

          <h1 className="font-display break-words text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            {displayTitle}
          </h1>
          {!titleMeta.isUserAuthored && titleMeta.source !== "hostname" ? (
            <p className="text-xs text-ink-muted">
              {titleMeta.source === "url_slug"
                ? "Suggested automatically from the link address"
                : "Suggested automatically from the saved page"}
            </p>
          ) : null}

          <div className="space-y-1.5">
            {safeUrl ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1.5 break-all text-sm font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
              >
                <span>{href}</span>
                <IconExternalLink className="h-3.5 w-3.5 shrink-0" />
                <span className="sr-only"> (opens in new tab)</span>
              </a>
            ) : (
              <p className="break-all text-sm font-medium text-ink-secondary">
                {getHostnameLabel(href)} — {href}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            {safeUrl ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClassName({ variant: "primary", size: "sm" })}
              >
                <IconExternalLink className="h-3.5 w-3.5" />
                <span>Open link</span>
              </a>
            ) : null}
            <Link
              to={`/app/resources/${resource.id}/edit`}
              className={buttonClassName({ variant: "secondary", size: "sm" })}
            >
              <IconEdit className="h-3.5 w-3.5" />
              <span>Edit</span>
            </Link>
            <Button
              variant="secondary"
              size="sm"
              loading={updateMutation.isPending}
              onClick={() =>
                updateMutation.mutate({
                  patch: { isFavourite: !resource.isFavourite },
                  capturedGen: sessionGeneration,
                })
              }
            >
              <IconStar
                filled={resource.isFavourite}
                className={`h-3.5 w-3.5 ${resource.isFavourite ? "text-star" : ""}`}
              />
              <span>{resource.isFavourite ? "Unfavourite" : "Favourite"}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={updateMutation.isPending}
              onClick={() =>
                updateMutation.mutate({
                  patch: { status: archived ? "active" : "archived" },
                  capturedGen: sessionGeneration,
                })
              }
            >
              {archived ? (
                <IconRestore className="h-3.5 w-3.5" />
              ) : (
                <IconArchive className="h-3.5 w-3.5" />
              )}
              <span>{archived ? "Restore" : "Archive"}</span>
            </Button>
            <Button variant="danger-outline" size="sm" onClick={() => setConfirmDelete(true)}>
              <IconTrash className="h-3.5 w-3.5" />
              <span>Delete</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {resource.progressStatus !== "reviewed" ? (
              <Button
                variant="ghost"
                size="sm"
                loading={updateMutation.isPending}
                onClick={() =>
                  updateMutation.mutate({
                    patch: { progressStatus: "reviewed" },
                    capturedGen: sessionGeneration,
                  })
                }
              >
                Mark reviewed
              </Button>
            ) : null}
            {resource.progressStatus !== "completed" ? (
              <Button
                variant="ghost"
                size="sm"
                loading={updateMutation.isPending}
                onClick={() =>
                  updateMutation.mutate({
                    patch: { progressStatus: "completed" },
                    capturedGen: sessionGeneration,
                  })
                }
              >
                Mark completed
              </Button>
            ) : null}
            {resource.progressStatus !== "unreviewed" ? (
              <Button
                variant="ghost"
                size="sm"
                loading={updateMutation.isPending}
                onClick={() =>
                  updateMutation.mutate({
                    patch: { progressStatus: "unreviewed" },
                    capturedGen: sessionGeneration,
                  })
                }
              >
                Mark unreviewed
              </Button>
            ) : null}
          </div>
        </header>

        {resource.description ? (
          <section className="space-y-1.5">
            <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
              Description
            </h2>
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-secondary">
              {resource.description}
            </p>
          </section>
        ) : null}

        <section className="space-y-2">
          <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
            Private note
          </h2>
          {resource.note ? (
            <div className="rounded-xl border border-brand-yellow bg-brand-yellow-soft/40 p-4">
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
                {resource.note}
              </p>
            </div>
          ) : (
            <p className="text-sm text-ink-muted">
              No private note added yet.{" "}
              <Link
                to={`/app/resources/${resource.id}/edit`}
                className="font-medium text-accent underline underline-offset-2"
              >
                Add a note
              </Link>
            </p>
          )}
        </section>

        {resource.tagIds.length > 0 ? (
          <section className="space-y-2">
            <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">Tags</h2>
            <div className="flex flex-wrap gap-1.5">
              {tagItems.map((tag) => (
                <Badge key={tag.id} tone="neutral">
                  {tag.name}
                </Badge>
              ))}
              {missingTagCount > 0 ? <Badge tone="neutral">+{missingTagCount} tag(s)</Badge> : null}
            </div>
          </section>
        ) : null}

        <section
          aria-labelledby="extraction-heading"
          className="space-y-3 rounded-xl border border-border bg-surface-subtle/50 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="extraction-heading"
                className="text-xs font-semibold tracking-wider text-ink-muted uppercase"
              >
                Extracted from page
              </h2>
              <span role="status" aria-live="polite">
                {resource.extraction.status === "queued" ? (
                  <Badge tone="neutral">Queued</Badge>
                ) : resource.extraction.status === "processing" ? (
                  <Badge tone="accent">Processing</Badge>
                ) : resource.extraction.status === "extracted" ? (
                  <Badge tone="success">Extracted</Badge>
                ) : resource.extraction.status === "limited" ? (
                  <Badge tone="warning">Limited</Badge>
                ) : resource.extraction.status === "failed" ? (
                  <Badge tone="danger">Failed</Badge>
                ) : (
                  <Badge tone="neutral">Not extracted</Badge>
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isExtractionActive && pollTimedOut ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setPollState({ key: pollKey, count: 0, timedOut: false });
                    void refetchDetail();
                  }}
                >
                  Check status
                </Button>
              ) : null}
              {resource.extraction.canRequestExtraction ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={extractMutation.isPending}
                  onClick={() => {
                    if (resource.extraction.requiresQueryConsent) {
                      setActionError(null);
                      setQueryConsentSnapshot({
                        resourceId: resource.id,
                        normalisedUrl: resource.normalisedUrl,
                        version: resource.version,
                        sessionGeneration,
                      });
                    } else {
                      extractMutation.mutate({
                        resourceId: resource.id,
                        allowQueryParams: false,
                        expectedUrl: resource.normalisedUrl,
                        expectedVersion: resource.version,
                        capturedGen: sessionGeneration,
                      });
                    }
                  }}
                >
                  {resource.extraction.status === "extracted" ||
                  resource.extraction.status === "limited" ||
                  resource.extraction.status === "failed"
                    ? "Retry extraction"
                    : "Extract details"}
                </Button>
              ) : null}
            </div>
          </div>

          {isExtractionActive ? (
            <p className="text-sm text-ink-secondary">
              {pollTimedOut
                ? "Still fetching details for this link. You can check again shortly or edit the details manually."
                : "Your link is saved safely. Webpage details are being fetched in the background."}
            </p>
          ) : null}

          {resource.extraction.errorMessage && !isExtractionActive ? (
            <p className="text-sm text-ink-secondary">{resource.extraction.errorMessage}</p>
          ) : null}

          {resource.extraction.status === "not_requested" &&
          !resource.extraction.errorMessage &&
          resource.extraction.canRequestExtraction ? (
            <p className="text-sm text-ink-muted">
              Page metadata has not been extracted yet. Your link remains fully editable manually.
            </p>
          ) : null}

          {resource.extraction.status === "extracted" ||
          resource.extraction.status === "limited" ? (
            <div className="space-y-3 border-t border-border pt-3">
              {resource.extraction.title ? (
                <div>
                  <p className="text-xs font-medium text-ink-muted">Page title</p>
                  <p className="mt-0.5 break-words text-sm font-medium text-ink">
                    {resource.extraction.title}
                  </p>
                </div>
              ) : null}
              {resource.extraction.description ? (
                <div>
                  <p className="text-xs font-medium text-ink-muted">Page description</p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-ink-secondary">
                    {resource.extraction.description}
                  </p>
                </div>
              ) : null}
              <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-muted">
                {resource.extraction.siteName ? (
                  <div>
                    <dt className="inline font-medium">Source: </dt>
                    <dd className="inline text-ink-secondary">{resource.extraction.siteName}</dd>
                  </div>
                ) : null}
                {resource.extraction.language ? (
                  <div>
                    <dt className="inline font-medium">Language: </dt>
                    <dd className="inline text-ink-secondary">{resource.extraction.language}</dd>
                  </div>
                ) : null}
                {resource.extraction.wordCount !== null && resource.extraction.wordCount > 0 ? (
                  <div>
                    <dt className="inline font-medium">Length: </dt>
                    <dd className="inline text-ink-secondary">
                      {resource.extraction.wordCount} words
                    </dd>
                  </div>
                ) : null}
                {resource.extraction.extractedAt ? (
                  <div>
                    <dt className="inline font-medium">Extracted: </dt>
                    <dd className="inline text-ink-secondary">
                      {formatTimestamp(resource.extraction.extractedAt, userTimezone)}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {resource.extraction.readableText ? (
                <div className="space-y-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowReadableText((prev) => !prev)}
                  >
                    {showReadableText ? "Hide extracted text" : "Show extracted text"}
                  </Button>
                  {showReadableText ? (
                    <div className="max-h-72 overflow-y-auto rounded-md border border-border bg-surface p-3">
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-secondary">
                        {resource.extraction.readableText}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        <ResourceReminderCard
          resourceId={resource.id}
          resourceTitle={displayTitle}
          isArchived={archived}
          activeReminder={resource.activeReminder}
          accountTimezone={userTimezone || "UTC"}
        />

        <EnrichmentPanel
          resourceId={resource.id}
          resourceVersion={resource.version}
          extractionGeneration={null}
          userTimezone={userTimezone}
          isArchived={archived}
          hasActiveReminder={resource.activeReminder !== null}
        />

        <RelatedResourcesPanel
          resourceId={resource.id}
          enabled={validId}
          extractionStatus={resource.extraction.status}
        />

        <footer className="border-t border-border pt-4">
          <dl className="grid gap-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-medium text-ink-muted">Saved</dt>
              <dd className="mt-0.5 text-ink-secondary">
                {formatTimestamp(resource.createdAt, userTimezone)}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-ink-muted">Last updated</dt>
              <dd className="mt-0.5 text-ink-secondary">
                {formatTimestamp(resource.updatedAt, userTimezone)}
              </dd>
            </div>
          </dl>
        </footer>
      </article>

      <ConfirmDialog
        open={queryConsentSnapshot !== null && isQueryConsentSnapshotValid}
        title="Extract a link with query parameters?"
        description="This URL includes query parameters (after '?') which can sometimes contain private IDs or access details. SaveDue will send the URL without fragments or your account information. Only continue if the link is safe to fetch."
        confirmLabel="Extract anyway"
        cancelLabel="Keep manual"
        busy={extractMutation.isPending}
        onCancel={() => setQueryConsentSnapshot(null)}
        onConfirm={() => {
          if (extractMutation.isPending) return;
          if (!queryConsentSnapshot || !isQueryConsentSnapshotValid) {
            setQueryConsentSnapshot(null);
            setActionError(
              "This link changed before confirmation. Please review the updated link and confirm extraction again.",
            );
            return;
          }
          extractMutation.mutate({
            resourceId: queryConsentSnapshot.resourceId,
            allowQueryParams: true,
            expectedUrl: queryConsentSnapshot.normalisedUrl,
            expectedVersion: queryConsentSnapshot.version,
            capturedGen: queryConsentSnapshot.sessionGeneration,
          });
        }}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this link?"
        description={`"${displayTitle}" and its private note will be permanently removed.`}
        confirmLabel="Delete link"
        cancelLabel="Cancel"
        destructive
        busy={deleteMutation.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          if (!deleteMutation.isPending) deleteMutation.mutate(sessionGeneration);
        }}
      />
    </div>
  );
}
