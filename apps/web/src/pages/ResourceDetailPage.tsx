import { isUuid } from "@saved-resources/shared/organisation-validation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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
import { queryKeys } from "../lib/query-keys.js";
import {
  formatTimestamp,
  getHostnameLabel,
  getResourceDisplayTitle,
  getResourceHref,
  isResourceArchived,
  isSafeExternalHttpUrl,
  resourcesApi,
  type ResourceStatus,
} from "../lib/resources-api.js";
import { Link } from "../router.js";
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

  const updateMutation = useMutation({
    mutationFn: async (input: {
      patch: { isFavourite?: boolean; status?: ResourceStatus };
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
      queryClient.setQueryData(queryKeys.resourceDetail(userId, updated.id), updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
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
      queryClient.removeQueries({ queryKey: queryKeys.resourceDetail(userId, resourceId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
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

      {actionError ? (
        <Alert tone="error">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      <article className="space-y-6 rounded-xl border border-border bg-surface p-5 sm:p-7">
        <header className="space-y-3 border-b border-border pb-5">
          <div className="flex flex-wrap items-center gap-2">
            {resource.isFavourite ? <Badge tone="star">Favourite</Badge> : null}
            {archived ? <Badge tone="warning">Archived</Badge> : null}
            {resource.categoryId ? (
              <Badge tone="accent">{categoryName ?? "Assigned category"}</Badge>
            ) : null}
          </div>

          <h1 className="break-words text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            {displayTitle}
          </h1>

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
            <div className="rounded-lg border border-border bg-surface-subtle/60 p-4">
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
