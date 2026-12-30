import { MAX_BULK_RESOURCES } from "@saved-resources/shared/organisation-validation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, useEffect } from "react";
import { CategorySelect, TagSelector } from "../components/resources/ResourceFormFields.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import {
  IconArchive,
  IconBookmark,
  IconEdit,
  IconExternalLink,
  IconNote,
  IconPlus,
  IconRestore,
  IconStar,
  IconTrash,
} from "../components/ui/Icons.js";
import { ConfirmDialog, Modal } from "../components/ui/Modal.js";
import { ResourceListSkeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import { useAuth } from "../auth-hooks.js";
import type { CapturedAuthContext } from "../api.js";
import {
  describeQueryError,
  useCategoriesInfinite,
  useResourcesInfinite,
  useTagsInfinite,
} from "../lib/data-hooks.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../lib/pwa-update-safety.js";
import { queryKeys } from "../lib/query-keys.js";
import {
  ApiRequestError,
  unwrapApiResult,
  unwrapVoidResult,
  useAuthExpiryRedirect,
} from "../lib/query-utils.js";
import {
  formatShortDate,
  getHostnameLabel,
  getResourceDisplayTitle,
  getResourceHref,
  isResourceArchived,
  isSafeExternalHttpUrl,
  resourcesApi,
  type BulkItemRef,
  type BulkResourceRequest,
  type ResourceStatus,
  type ResourceSummary,
} from "../lib/resources-api.js";
import { SearchFilterBar } from "../components/resources/SearchFilterBar.js";
import { useRouter } from "../router-hooks.js";
import {
  EMPTY_LIBRARY_SEARCH_STATE,
  canonicalSearchCacheKey,
  deriveClientSearchScope,
  hasActiveSearchOrFilters,
  parseLibrarySearchState,
  serializeLibrarySearchState,
  type LibrarySearchState,
} from "../lib/search-params.js";
import { Link } from "../router.js";

type BulkDialogMode = "set-category" | "add-tags" | "remove-tags" | "delete" | null;

export function LibraryPage() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const { location, navigate } = useRouter();
  const userId = account?.user.id ?? "";
  const sessionId = account?.session.id ?? "";
  const userTimezone = account?.preferences.timezone;
  const captureAuth = (): CapturedAuthContext | null =>
    userId && sessionId ? { userId, sessionId, generation: sessionGeneration } : null;
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  // Client-only session history scope guard: prevents restoring a previous
  // session's (or unassociated deep link's) search/filter query parameters
  // into the current authenticated user's interface or outgoing API requests.
  const currentSearchScope = useMemo(
    () => (userId && sessionId ? deriveClientSearchScope(userId, sessionId) : null),
    [userId, sessionId],
  );
  const isForeignSearchUrl =
    location.pathname === "/app" &&
    location.search.length > 0 &&
    currentSearchScope !== null &&
    location.historyScope !== currentSearchScope;

  // Committed search, filter, and sort state derived directly from the URL query string
  // ONLY when bound to the current authenticated session history scope.
  const searchState = useMemo(
    () =>
      isForeignSearchUrl ? EMPTY_LIBRARY_SEARCH_STATE : parseLibrarySearchState(location.search),
    [isForeignSearchUrl, location.search],
  );
  const searchKey = useMemo(() => canonicalSearchCacheKey(searchState), [searchState]);
  const anyActiveFilter = hasActiveSearchOrFilters(searchState);

  useEffect(() => {
    if (isForeignSearchUrl && currentSearchScope) {
      navigate("/app", { replace: true, bypassDirty: true, searchScope: currentSearchScope });
    }
  }, [isForeignSearchUrl, currentSearchScope, navigate]);

  const resourcesQuery = useResourcesInfinite(userId, searchState, {
    enabled: !isForeignSearchUrl,
  });
  const categoriesQuery = useCategoriesInfinite(userId);
  const tagsQuery = useTagsInfinite(userId);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [prevSearchKey, setPrevSearchKey] = useState(searchKey);
  const [actionError, setActionError] = useState<string | null>(null);
  const [bulkSummary, setBulkSummary] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ResourceSummary | null>(null);
  const [bulkDialog, setBulkDialog] = useState<BulkDialogMode>(null);
  // Snapshot exact confirmed target IDs + versions when opening a bulk dialog so
  // background list refreshes can never silently alter the confirmed operation set.
  const [bulkSnapshotItems, setBulkSnapshotItems] = useState<BulkItemRef[]>([]);
  const [bulkCategoryId, setBulkCategoryId] = useState<string>("");
  const [bulkTagIds, setBulkTagIds] = useState<string[]>([]);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const bulkInFlightRef = useRef(false);

  // Clear selection and open bulk snapshots immediately when search/filter/sort context changes
  // so a hidden resource from a previous result set can never be targeted by bulk actions.
  if (searchKey !== prevSearchKey) {
    setPrevSearchKey(searchKey);
    setSelectedIds([]);
    setBulkDialog(null);
    setBulkSnapshotItems([]);
    setBulkSummary(null);
  }

  const commitSearchState = (next: LibrarySearchState, options?: { replace?: boolean }) => {
    const qs = serializeLibrarySearchState(next);
    const target = `/app${qs}`;
    if (options?.replace) {
      navigate(target, {
        replace: true,
        bypassDirty: true,
        searchScope: currentSearchScope,
      });
    } else {
      navigate(target, { searchScope: currentSearchScope });
    }
  };

  const loadedItems = resourcesQuery.items;
  const loadedById = useMemo(
    () => new Map(loadedItems.map((item) => [item.id, item])),
    [loadedItems],
  );

  const activeSelectedIds = useMemo(
    () => selectedIds.filter((id) => loadedById.has(id)),
    [selectedIds, loadedById],
  );

  // Server-side filtering now determines the returned items directly.
  const visibleItems = loadedItems;

  const toggleMutation = useMutation({
    mutationFn: async (input: {
      resource: ResourceSummary;
      patch: { isFavourite?: boolean; status?: ResourceStatus };
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await resourcesApi.update(
          input.resource.id,
          {
            expectedVersion: input.resource.version,
            ...input.patch,
          },
          input.authContext,
        ),
        "Unable to update this link.",
      ),
    onMutate: ({ resource }) => {
      setActionError(null);
      setRowBusyId(resource.id);
    },
    onSuccess: async (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (vars.patch.status !== undefined) {
        void invalidateRelatedResources(queryClient, userId);
      }
      queryClient.setQueryData(queryKeys.resourceDetail(userId, updated.id), updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        invalidateDashboard(queryClient, userId),
        ...(vars.patch.status !== undefined
          ? [
              queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
              queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
            ]
          : []),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      if (vars.patch.isFavourite !== undefined) {
        toast.push(
          updated.isFavourite ? "Added to favourites." : "Removed from favourites.",
          "success",
        );
      } else if (vars.patch.status !== undefined) {
        toast.push(isResourceArchived(updated) ? "Link archived." : "Link restored.", "success");
      }
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError(
          "This link was modified in another tab or device. The list has been refreshed with the latest version.",
        );
        await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
        return;
      }
      setActionError(describeQueryError(error, "Unable to update this link."));
    },
    onSettled: (_data, _err, vars) => {
      if (isCurrentSession(vars.capturedGen)) {
        setRowBusyId(null);
      }
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (input: {
      resourceId: string;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapVoidResult(
        await resourcesApi.delete(input.resourceId, input.authContext),
        "Unable to delete this link.",
      ),
    onSuccess: async (_data, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      void invalidateRelatedResources(queryClient, userId);
      queryClient.removeQueries({ queryKey: queryKeys.resourceDetail(userId, vars.resourceId) });
      setSelectedIds((prev) => prev.filter((id) => id !== vars.resourceId));
      setDeleteTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Link deleted.", "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      setDeleteTarget(null);
      if (error instanceof ApiRequestError && error.status === 404) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
        toast.push("That link was already deleted.", "info");
        return;
      }
      setActionError(describeQueryError(error, "Unable to delete this link."));
    },
  });

  const bulkMutation = useMutation({
    mutationFn: async (input: {
      payload: BulkResourceRequest;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await resourcesApi.bulk(input.payload, input.authContext),
        "Bulk action could not be completed.",
      ),
    onMutate: () => {
      setActionError(null);
      setBulkSummary(null);
    },
    onSuccess: async (result, vars) => {
      bulkInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      setBulkDialog(null);
      setBulkSnapshotItems([]);
      setBulkTagIds([]);
      setBulkCategoryId("");
      void invalidateRelatedResources(queryClient, userId);
      setSelectedIds([]);
      if (vars.payload.action === "archive" || vars.payload.action === "restore") {
        // Fire-and-forget so unrelated notification/unread-count retries never block bulk actions.
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resources(userId) }),
        invalidateDashboard(queryClient, userId),
        ...(vars.payload.action === "archive" || vars.payload.action === "delete"
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) })]
          : []),
        ...(vars.payload.action === "delete"
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) })]
          : []),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      const labelMap: Record<BulkResourceRequest["action"], string> = {
        "set-category": "Updated category",
        "add-tags": "Added tags",
        "remove-tags": "Removed tags",
        archive: "Archived",
        restore: "Restored",
        delete: "Deleted",
      };
      const summary = `${labelMap[result.action]}: ${result.affectedCount} updated, ${result.unchangedCount} unchanged (${result.requestedCount} selected).`;
      setBulkSummary(summary);
      toast.push(summary, "success");
    },
    onError: async (error, vars) => {
      bulkInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      setBulkDialog(null);
      setBulkSnapshotItems([]);
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError(
          "One or more selected links changed or were removed since loading. Your selection has been kept while the list refreshes.",
        );
        await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
        return;
      }
      if (error instanceof ApiRequestError && error.status === 429) {
        setActionError(
          error.errorCode === "TAG_LIMIT"
            ? "Adding those tags would exceed the 20-tag limit on at least one selected link. No changes were applied."
            : describeQueryError(error, "Bulk action was rate-limited. Please wait and try again."),
        );
        return;
      }
      setActionError(describeQueryError(error, "Bulk action could not be completed."));
    },
  });

  useTrackUnsavedWork("library-dialog", bulkDialog !== null || deleteTarget !== null);
  useTrackActiveOperation(
    "library-mutations",
    toggleMutation.isPending || deleteMutation.isPending || bulkMutation.isPending,
  );

  const toggleSelection = (resourceId: string) => {
    setActionError(null);
    setSelectedIds((prev) => {
      if (prev.includes(resourceId)) {
        return prev.filter((id) => id !== resourceId);
      }
      if (prev.length >= MAX_BULK_RESOURCES) {
        setActionError(`You can select up to ${MAX_BULK_RESOURCES} links at a time.`);
        return prev;
      }
      return [...prev, resourceId];
    });
  };

  const selectAllVisible = () => {
    setActionError(null);
    const next = visibleItems.slice(0, MAX_BULK_RESOURCES).map((item) => item.id);
    setSelectedIds(next);
    if (visibleItems.length > MAX_BULK_RESOURCES) {
      setActionError(
        `Selected the first ${MAX_BULK_RESOURCES} visible links (maximum per bulk action).`,
      );
    }
  };

  const snapshotSelectedItems = (): BulkItemRef[] =>
    activeSelectedIds
      .map((id) => loadedById.get(id))
      .filter((item): item is ResourceSummary => item !== undefined)
      .slice(0, MAX_BULK_RESOURCES)
      .map((item) => ({ resourceId: item.id, expectedVersion: item.version }));

  const openBulkDialog = (mode: Exclude<BulkDialogMode, null>) => {
    const items = snapshotSelectedItems();
    if (items.length === 0) return;
    setBulkSnapshotItems(items);
    if (mode === "set-category") setBulkCategoryId("");
    if (mode === "add-tags" || mode === "remove-tags") setBulkTagIds([]);
    setBulkDialog(mode);
  };

  const closeBulkDialog = () => {
    if (bulkMutation.isPending) return;
    setBulkDialog(null);
    setBulkSnapshotItems([]);
  };

  const runBulk = (action: BulkResourceRequest["action"], explicitItems?: BulkItemRef[]) => {
    if (bulkInFlightRef.current) return;
    const items = explicitItems ?? snapshotSelectedItems();
    if (items.length === 0) return;

    const capturedGen = sessionGeneration;
    const authContext = captureAuth();
    if (action === "archive" || action === "restore" || action === "delete") {
      bulkInFlightRef.current = true;
      bulkMutation.mutate({ payload: { action, items }, capturedGen, authContext });
      return;
    }
    if (action === "set-category") {
      bulkInFlightRef.current = true;
      bulkMutation.mutate({
        payload: { action: "set-category", items, categoryId: bulkCategoryId || null },
        capturedGen,
        authContext,
      });
      return;
    }
    if ((action === "add-tags" || action === "remove-tags") && bulkTagIds.length > 0) {
      bulkInFlightRef.current = true;
      bulkMutation.mutate({
        payload: { action, items, tagIds: bulkTagIds },
        capturedGen,
        authContext,
      });
    }
  };

  const loadedCountLabel = resourcesQuery.hasNextPage
    ? `${loadedItems.length} shown (more available)`
    : `${loadedItems.length} ${loadedItems.length === 1 ? "link" : "links"} shown`;

  const isInvalidCursorError =
    resourcesQuery.error instanceof ApiRequestError &&
    resourcesQuery.error.errorCode === "INVALID_CURSOR";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Library
          </h1>
          <p className="mt-1 text-sm text-ink-secondary" aria-live="polite">
            {resourcesQuery.isLoading
              ? "Loading your saved links..."
              : resourcesQuery.isError
                ? "Could not load results"
                : `Your private collection · ${loadedCountLabel}${
                    resourcesQuery.isFetching && !resourcesQuery.isFetchingNextPage
                      ? " · Updating…"
                      : ""
                  }`}
          </p>
        </div>
        {/* Mobile header already renders a compact Save link CTA */}
        <div className="hidden lg:block">
          <Link to="/app/resources/new" className={buttonClassName({ variant: "primary" })}>
            <IconPlus className="h-4 w-4" />
            <span>Save link</span>
          </Link>
        </div>
      </div>

      {actionError ? (
        <Alert tone="error">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      {bulkSummary ? (
        <Alert tone="success">
          <p>{bulkSummary}</p>
        </Alert>
      ) : null}

      <SearchFilterBar
        key={currentSearchScope ?? "anon"}
        searchState={searchState}
        onCommit={commitSearchState}
        categories={categoriesQuery.items}
        categoriesHasNextPage={categoriesQuery.hasNextPage}
        categoriesFetchingNext={categoriesQuery.isFetchingNextPage}
        onLoadMoreCategories={() => void categoriesQuery.fetchNextPage()}
        tags={tagsQuery.items}
        tagsHasNextPage={tagsQuery.hasNextPage}
        tagsFetchingNext={tagsQuery.isFetchingNextPage}
        onLoadMoreTags={() => void tagsQuery.fetchNextPage()}
        timezone={userTimezone ?? "UTC"}
        disabled={bulkMutation.isPending}
      />

      {visibleItems.length > 0 ? (
        <div className="flex flex-wrap items-center justify-end gap-3 text-xs text-ink-muted">
          <button
            type="button"
            onClick={selectAllVisible}
            className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
          >
            Select loaded ({Math.min(visibleItems.length, MAX_BULK_RESOURCES)})
          </button>
        </div>
      ) : null}

      {activeSelectedIds.length > 0 ? (
        <section
          aria-label="Bulk actions"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-ink bg-accent-subtle px-4 py-3 shadow-[3px_3px_0_0_var(--color-ink)]"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-semibold text-ink">
              {activeSelectedIds.length} selected
            </span>
            <span className="text-xs text-ink-secondary">(max {MAX_BULK_RESOURCES})</span>
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
              Clear
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={bulkMutation.isPending}
              onClick={() => openBulkDialog("set-category")}
            >
              Category
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={bulkMutation.isPending}
              onClick={() => openBulkDialog("add-tags")}
            >
              Add tags
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={bulkMutation.isPending}
              onClick={() => openBulkDialog("remove-tags")}
            >
              Remove tags
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={bulkMutation.isPending}
              onClick={() => runBulk("archive")}
            >
              Archive
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={bulkMutation.isPending}
              onClick={() => runBulk("restore")}
            >
              Restore
            </Button>
            <Button
              variant="danger-outline"
              size="sm"
              disabled={bulkMutation.isPending}
              onClick={() => openBulkDialog("delete")}
            >
              Delete
            </Button>
          </div>
        </section>
      ) : null}

      {resourcesQuery.isLoading ? (
        <ResourceListSkeleton count={4} />
      ) : resourcesQuery.isError && loadedItems.length === 0 ? (
        <Alert
          tone="error"
          title={isInvalidCursorError ? "Results need to reload" : "Could not load your library"}
        >
          <p>{describeQueryError(resourcesQuery.error, "Unable to load your saved links.")}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (isInvalidCursorError) {
                  void queryClient.resetQueries({
                    queryKey: queryKeys.resourceSearchList(userId, searchKey),
                  });
                } else {
                  void resourcesQuery.refetch();
                }
              }}
            >
              {isInvalidCursorError ? "Reload first page" : "Retry"}
            </Button>
            {anyActiveFilter ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => commitSearchState(EMPTY_LIBRARY_SEARCH_STATE)}
              >
                Clear search and filters
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : loadedItems.length === 0 && !anyActiveFilter ? (
        <EmptyState
          icon={<IconBookmark className="h-5 w-5" />}
          title="Your library is empty"
          description="Save your first link in seconds. You can add a title, category, tags, or private note now or come back to it later."
          action={
            <Link to="/app/resources/new" className={buttonClassName({ variant: "primary" })}>
              <IconPlus className="h-4 w-4" />
              <span>Save your first link</span>
            </Link>
          }
        />
      ) : loadedItems.length === 0 ? (
        <EmptyState
          icon={<IconBookmark className="h-5 w-5" />}
          title="No links match your search or filters"
          description="Try broadening your search terms or clearing active filters to see more of your saved links."
          action={
            <Button
              variant="secondary"
              onClick={() => commitSearchState(EMPTY_LIBRARY_SEARCH_STATE)}
            >
              Clear search and filters
            </Button>
          }
        />
      ) : (
        <ul className="space-y-3" aria-label="Saved resources">
          {visibleItems.map((resource) => {
            const selected = activeSelectedIds.includes(resource.id);
            const href = getResourceHref(resource);
            const archived = isResourceArchived(resource);
            const displayTitle = getResourceDisplayTitle(resource);
            const hostname = getHostnameLabel(href);
            const safeUrl = isSafeExternalHttpUrl(href);
            const categoryName = resource.categoryId
              ? categoriesQuery.byId.get(resource.categoryId)?.name
              : undefined;
            const visibleTags = resource.tagIds
              .map((tagId) => tagsQuery.byId.get(tagId))
              .filter((t): t is NonNullable<typeof t> => t !== undefined);
            const hiddenTagCount = resource.tagIds.length - visibleTags.length;
            const busy = rowBusyId === resource.id;

            return (
              <li
                key={resource.id}
                className={`rounded-2xl transition-none ${
                  selected
                    ? "border-2 border-ink bg-surface-selected shadow-[3px_3px_0_0_var(--color-ink)]"
                    : archived
                      ? "border border-border bg-surface/80"
                      : "border border-ink/20 bg-surface shadow-[2px_2px_0_0_rgba(33,25,21,0.06)] hover:border-ink/50"
                }`}
              >
                <article className="flex items-start gap-3 p-4 sm:p-5">
                  <div className="pt-0.5">
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleSelection(resource.id)}
                      aria-label={`Select ${displayTitle}`}
                      className="h-4 w-4 rounded border-border-strong accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <h2 className="text-base leading-snug font-semibold text-ink">
                          <Link
                            to={`/app/resources/${resource.id}`}
                            className="break-words rounded hover:text-accent hover:underline hover:underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            {displayTitle}
                          </Link>
                        </h2>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                          {safeUrl ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-1 truncate font-medium text-ink-secondary hover:text-accent hover:underline"
                            >
                              <span className="truncate">{resource.title ? hostname : href}</span>
                              <IconExternalLink className="h-3 w-3 shrink-0" />
                              <span className="sr-only"> (opens in new tab)</span>
                            </a>
                          ) : (
                            <span className="truncate font-medium text-ink-secondary">
                              {resource.title ? hostname : href}
                            </span>
                          )}
                          <span>Saved {formatShortDate(resource.createdAt, userTimezone)}</span>
                          {resource.hasNote ? (
                            <span className="inline-flex items-center gap-1 text-ink-secondary">
                              <IconNote className="h-3.5 w-3.5 shrink-0" />
                              <span>Has note</span>
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="-ml-2 flex shrink-0 flex-wrap items-center gap-1 sm:ml-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-pressed={resource.isFavourite}
                          aria-label={
                            resource.isFavourite
                              ? `Remove ${displayTitle} from favourites`
                              : `Add ${displayTitle} to favourites`
                          }
                          title={resource.isFavourite ? "Unfavourite" : "Favourite"}
                          onClick={() =>
                            toggleMutation.mutate({
                              resource,
                              patch: { isFavourite: !resource.isFavourite },
                              capturedGen: sessionGeneration,
                              authContext: captureAuth(),
                            })
                          }
                          className={resource.isFavourite ? "text-star" : "text-ink-muted"}
                        >
                          <IconStar filled={resource.isFavourite} className="h-4 w-4" />
                        </Button>
                        <Link
                          to={`/app/resources/${resource.id}/edit`}
                          aria-label={`Edit ${displayTitle}`}
                          title="Edit"
                          className={buttonClassName({ variant: "ghost", size: "icon" })}
                        >
                          <IconEdit className="h-4 w-4" />
                        </Link>
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-label={
                            archived ? `Restore ${displayTitle}` : `Archive ${displayTitle}`
                          }
                          title={archived ? "Restore" : "Archive"}
                          onClick={() =>
                            toggleMutation.mutate({
                              resource,
                              patch: { status: archived ? "active" : "archived" },
                              capturedGen: sessionGeneration,
                              authContext: captureAuth(),
                            })
                          }
                        >
                          {archived ? (
                            <IconRestore className="h-4 w-4" />
                          ) : (
                            <IconArchive className="h-4 w-4" />
                          )}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-label={`Delete ${displayTitle}`}
                          title="Delete"
                          onClick={() => setDeleteTarget(resource)}
                          className="text-ink-muted hover:bg-danger-subtle hover:text-danger"
                        >
                          <IconTrash className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>

                    {resource.description ? (
                      <p className="line-clamp-2 break-words text-sm leading-relaxed text-ink-secondary">
                        {resource.description}
                      </p>
                    ) : null}

                    {archived ||
                    resource.isFavourite ||
                    resource.progressStatus !== "unreviewed" ||
                    resource.activeReminder !== null ||
                    resource.categoryId ||
                    resource.tagIds.length > 0 ||
                    resource.extraction.status !== "not_requested" ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {resource.isFavourite ? <Badge tone="star">Favourite</Badge> : null}
                        {archived ? <Badge tone="warning">Archived</Badge> : null}
                        {resource.progressStatus === "reviewed" ? (
                          <Badge tone="accent">Reviewed</Badge>
                        ) : resource.progressStatus === "completed" ? (
                          <Badge tone="success">Completed</Badge>
                        ) : null}
                        {resource.activeReminder ? (
                          <Badge tone={resource.activeReminder.isOverdue ? "danger" : "accent"}>
                            {resource.activeReminder.isOverdue ? "Overdue" : "Reminder"}{" "}
                            {formatShortDate(resource.activeReminder.dueAt, userTimezone)}
                          </Badge>
                        ) : null}
                        {resource.extraction.status === "queued" ? (
                          <Badge tone="neutral">Queued</Badge>
                        ) : resource.extraction.status === "processing" ? (
                          <Badge tone="accent">Extracting</Badge>
                        ) : resource.extraction.status === "extracted" ? (
                          <Badge tone="success">Extracted</Badge>
                        ) : resource.extraction.status === "limited" ? (
                          <Badge tone="warning">Limited</Badge>
                        ) : resource.extraction.status === "failed" ? (
                          <Badge tone="danger">Extraction failed</Badge>
                        ) : null}
                        {resource.categoryId ? (
                          <Badge tone="accent">{categoryName ?? "Category"}</Badge>
                        ) : null}
                        {visibleTags.map((tag) => (
                          <Badge key={tag.id} tone="neutral">
                            {tag.name}
                          </Badge>
                        ))}
                        {hiddenTagCount > 0 ? (
                          <Badge tone="neutral">+{hiddenTagCount} tag(s)</Badge>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {resourcesQuery.isFetchNextPageError ? (
        <Alert
          tone="error"
          title={isInvalidCursorError ? "Results changed while paginating" : "Could not load more"}
        >
          <p>
            {describeQueryError(resourcesQuery.error, "Unable to load the next page of links.")}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (isInvalidCursorError) {
                  void queryClient.resetQueries({
                    queryKey: queryKeys.resourceSearchList(userId, searchKey),
                  });
                } else {
                  void resourcesQuery.fetchNextPage();
                }
              }}
            >
              {isInvalidCursorError ? "Reload first page" : "Retry loading more"}
            </Button>
          </div>
        </Alert>
      ) : null}

      {resourcesQuery.hasNextPage ? (
        <div className="flex justify-center pt-2">
          <Button
            variant="secondary"
            disabled={resourcesQuery.isFetchingNextPage}
            loading={resourcesQuery.isFetchingNextPage}
            onClick={() => {
              if (!resourcesQuery.isFetchingNextPage) {
                void resourcesQuery.fetchNextPage();
              }
            }}
          >
            {resourcesQuery.isFetchingNextPage ? "Loading more..." : "Load more"}
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete this link?"
        description={
          deleteTarget
            ? `"${getResourceDisplayTitle(deleteTarget)}" and its private note will be permanently removed.`
            : ""
        }
        confirmLabel="Delete link"
        cancelLabel="Cancel"
        destructive
        busy={deleteMutation.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget && !deleteMutation.isPending) {
            deleteMutation.mutate({
              resourceId: deleteTarget.id,
              capturedGen: sessionGeneration,
              authContext: captureAuth(),
            });
          }
        }}
      />

      <ConfirmDialog
        open={bulkDialog === "delete"}
        title={`Delete ${bulkSnapshotItems.length} selected ${bulkSnapshotItems.length === 1 ? "link" : "links"}?`}
        description="Selected links and their private notes will be permanently removed. This cannot be undone."
        confirmLabel={`Delete ${bulkSnapshotItems.length}`}
        cancelLabel="Cancel"
        destructive
        busy={bulkMutation.isPending}
        onCancel={closeBulkDialog}
        onConfirm={() => runBulk("delete", bulkSnapshotItems)}
      />

      <Modal
        open={bulkDialog === "set-category"}
        onClose={closeBulkDialog}
        dismissible={!bulkMutation.isPending}
        title="Set category"
        description={`Apply a category (or clear it) across ${bulkSnapshotItems.length} selected link(s).`}
        footer={
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button variant="secondary" onClick={closeBulkDialog} disabled={bulkMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={bulkMutation.isPending}
              onClick={() => runBulk("set-category", bulkSnapshotItems)}
            >
              Apply category
            </Button>
          </div>
        }
      >
        <CategorySelect
          id="bulk-category"
          value={bulkCategoryId}
          onChange={setBulkCategoryId}
          categories={categoriesQuery.items}
          noneLabel="Clear category (none)"
          hasNextPage={categoriesQuery.hasNextPage}
          isFetchingNextPage={categoriesQuery.isFetchingNextPage}
          onLoadMore={() => void categoriesQuery.fetchNextPage()}
        />
      </Modal>

      <Modal
        open={bulkDialog === "add-tags" || bulkDialog === "remove-tags"}
        onClose={closeBulkDialog}
        dismissible={!bulkMutation.isPending}
        title={bulkDialog === "add-tags" ? "Add tags" : "Remove tags"}
        description={
          bulkDialog === "add-tags"
            ? `Choose tags to add to ${bulkSnapshotItems.length} selected link(s).`
            : `Choose tags to remove from ${bulkSnapshotItems.length} selected link(s).`
        }
        footer={
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button variant="secondary" onClick={closeBulkDialog} disabled={bulkMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={bulkTagIds.length === 0}
              loading={bulkMutation.isPending}
              onClick={() => {
                if (bulkDialog === "add-tags" || bulkDialog === "remove-tags") {
                  runBulk(bulkDialog, bulkSnapshotItems);
                }
              }}
            >
              {bulkDialog === "add-tags" ? "Add selected tags" : "Remove selected tags"}
            </Button>
          </div>
        }
      >
        <TagSelector
          idPrefix="bulk-tags"
          selectedIds={bulkTagIds}
          onChange={setBulkTagIds}
          tags={tagsQuery.items}
          hasNextPage={tagsQuery.hasNextPage}
          isFetchingNextPage={tagsQuery.isFetchingNextPage}
          onLoadMore={() => void tagsQuery.fetchNextPage()}
        />
      </Modal>
    </div>
  );
}
