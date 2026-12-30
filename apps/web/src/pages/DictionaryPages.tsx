import {
  CATEGORY_NAME_MAX,
  TAG_NAME_MAX,
  dictionaryName,
  type Dictionary,
} from "@saved-resources/shared/organisation-validation";
import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { FormField, TextInput } from "../components/ui/Field.js";
import { IconEdit, IconFolder, IconPlus, IconTag, IconTrash } from "../components/ui/Icons.js";
import { ConfirmDialog } from "../components/ui/Modal.js";
import { Skeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import type { CapturedAuthContext } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { describeQueryError, useCategoriesInfinite, useTagsInfinite } from "../lib/data-hooks.js";
import {
  categoriesApi,
  tagsApi,
  type DictionaryItem,
  type DictionaryListPage,
} from "../lib/organisation-api.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import {
  ApiRequestError,
  unwrapApiResult,
  unwrapVoidResult,
  useAuthExpiryRedirect,
} from "../lib/query-utils.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../lib/pwa-update-safety.js";

type DictionaryQuery = UseInfiniteQueryResult<
  InfiniteData<DictionaryListPage, string | null>,
  Error
> & {
  items: DictionaryItem[];
};

function DictionaryManager({ kind, listQuery }: { kind: Dictionary; listQuery: DictionaryQuery }) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const sessionId = account?.session.id ?? "";
  const captureAuth = (): CapturedAuthContext | null =>
    userId && sessionId ? { userId, sessionId, generation: sessionGeneration } : null;
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const isCategories = kind === "categories";
  const singular = isCategories ? "category" : "tag";
  const SingularTitle = isCategories ? "Category" : "Tag";
  const PluralTitle = isCategories ? "Categories" : "Tags";
  const maxLen = isCategories ? CATEGORY_NAME_MAX : TAG_NAME_MAX;
  const api = isCategories ? categoriesApi : tagsApi;
  const key = isCategories ? queryKeys.categories(userId) : queryKeys.tags(userId);

  const [newName, setNewName] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [editing, setEditing] = useState<DictionaryItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DictionaryItem | null>(null);
  useTrackUnsavedWork(`dictionary-${kind}`, Boolean(newName.trim() || editing !== null));
  const createInFlightRef = useRef(false);
  const renameInFlightRef = useRef(false);

  const createMutation = useMutation({
    mutationFn: async (input: {
      name: string;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await api.create(input.name, input.authContext),
        `Unable to create ${singular}.`,
      ),
    onSuccess: async (created, vars) => {
      createInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      setNewName("");
      setFormError(null);
      await queryClient.invalidateQueries({ queryKey: key });
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(`Created ${singular} "${created.name}".`, "success");
    },
    onError: (error, vars) => {
      createInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError) {
        if (error.errorCode === "DUPLICATE_NAME" || error.status === 409) {
          setFormError(`A ${singular} with that name already exists.`);
          return;
        }
        if (error.errorCode === "QUOTA_EXCEEDED") {
          setFormError(`You have reached the maximum number of ${PluralTitle.toLowerCase()}.`);
          return;
        }
      }
      setFormError(describeQueryError(error, `Unable to create ${singular}.`));
    },
  });

  const renameMutation = useMutation({
    mutationFn: async (input: {
      item: DictionaryItem;
      name: string;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await api.rename(
          input.item.id,
          {
            name: input.name,
            expectedVersion: input.item.version,
          },
          input.authContext,
        ),
        `Unable to rename ${singular}.`,
      ),
    onSuccess: async (updated, vars) => {
      renameInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      setEditing(null);
      setEditName("");
      setEditError(null);
      await queryClient.invalidateQueries({ queryKey: key });
      // Tag names are indexed in server-side resource search; invalidate cached
      // resource list/search variants immediately on tag rename.
      if (!isCategories) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
      }
      void invalidateRelatedResources(queryClient, userId);
      await invalidateDashboard(queryClient, userId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(`Renamed to "${updated.name}".`, "success");
    },
    onError: async (error, vars) => {
      renameInFlightRef.current = false;
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;

      if (error instanceof ApiRequestError) {
        if (error.status === 404 || error.errorCode === "NOT_FOUND") {
          setEditing(null);
          setEditName("");
          setFormError(`That ${singular} was deleted in another tab or device.`);
          await queryClient.invalidateQueries({ queryKey: key });
          return;
        }
        if (error.errorCode === "DUPLICATE_NAME") {
          setEditError(
            `Another ${singular} already uses that name. Please choose a different name.`,
          );
          return;
        }
        if (error.errorCode === "VERSION_CONFLICT" || error.status === 409) {
          // Fetch latest entry so the inline editor updates its expectedVersion
          // without losing the user's entered name.
          const latest = await api.get(vars.item.id, undefined, vars.authContext);
          if (!isCurrentSession(vars.capturedGen)) return;
          if (latest.ok && latest.data) {
            setEditing(latest.data);
            setEditError(
              `This ${singular} was changed elsewhere (now "${latest.data.name}"). Review your draft below and save again to confirm.`,
            );
          } else if (latest.status === 404) {
            setEditing(null);
            setEditName("");
            setFormError(`That ${singular} was deleted elsewhere.`);
          } else {
            setEditError(
              `This ${singular} changed elsewhere. Your draft is preserved—please refresh and try again.`,
            );
          }
          await queryClient.invalidateQueries({ queryKey: key });
          return;
        }
      }
      setEditError(describeQueryError(error, `Unable to rename ${singular}.`));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (input: {
      id: string;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapVoidResult(
        await api.delete(input.id, input.authContext),
        `Unable to delete ${singular}.`,
      ),
    onSuccess: async (_data, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: key });
      await queryClient.invalidateQueries({ queryKey: queryKeys.resources(userId) });
      void invalidateRelatedResources(queryClient, userId);
      await invalidateDashboard(queryClient, userId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(`${SingularTitle} deleted.`, "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      setDeleteTarget(null);
      if (error instanceof ApiRequestError && error.status === 404) {
        await queryClient.invalidateQueries({ queryKey: key });
        toast.push(`That ${singular} was already deleted.`, "info");
        return;
      }
      setFormError(describeQueryError(error, `Unable to delete ${singular}.`));
    },
  });
  useTrackActiveOperation(
    `dictionary-busy-${kind}`,
    createMutation.isPending || renameMutation.isPending || deleteMutation.isPending,
  );

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    if (createInFlightRef.current) return;
    setFormError(null);
    const parsed = dictionaryName(newName, kind);
    if (!parsed) {
      setFormError(
        `Enter a valid ${singular} name (1–${maxLen} visible characters, no control characters).`,
      );
      return;
    }
    createInFlightRef.current = true;
    createMutation.mutate({
      name: parsed.name,
      capturedGen: sessionGeneration,
      authContext: captureAuth(),
    });
  };

  const handleRename = (e: FormEvent) => {
    e.preventDefault();
    if (!editing || renameInFlightRef.current) return;
    setEditError(null);
    const parsed = dictionaryName(editName, kind);
    if (!parsed) {
      setEditError(`Enter a valid ${singular} name (1–${maxLen} visible characters).`);
      return;
    }
    if (parsed.name === editing.name) {
      setEditing(null);
      setEditName("");
      return;
    }
    renameInFlightRef.current = true;
    renameMutation.mutate({
      item: editing,
      name: parsed.name,
      capturedGen: sessionGeneration,
      authContext: captureAuth(),
    });
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          {PluralTitle}
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          {isCategories
            ? "Group saved links into broad topics. Each link can belong to one category."
            : "Add flexible labels to saved links. Each link can have up to 20 tags."}
        </p>
      </div>

      <form
        onSubmit={handleCreate}
        noValidate
        className="space-y-3 rounded-2xl border-2 border-ink bg-surface p-5 shadow-[4px_4px_0_0_var(--color-ink)]"
      >
        {formError ? (
          <Alert tone="error">
            <p className="break-words">{formError}</p>
          </Alert>
        ) : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <FormField
              id={`new-${kind}-name`}
              label={`New ${singular}`}
              hint={`Up to ${maxLen} characters · duplicates are matched case-insensitively`}
            >
              {(ariaProps) => (
                <TextInput
                  {...ariaProps}
                  type="text"
                  placeholder={isCategories ? "e.g. Reading list" : "e.g. to-read"}
                  disabled={createMutation.isPending}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
              )}
            </FormField>
          </div>
          <Button
            type="submit"
            variant="primary"
            loading={createMutation.isPending}
            className="sm:mb-[22px]"
          >
            <IconPlus className="h-4 w-4" />
            <span>Add {singular}</span>
          </Button>
        </div>
      </form>

      {listQuery.isLoading ? (
        <div role="status" aria-live="polite" className="space-y-2">
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-14 w-full rounded-xl" />
        </div>
      ) : listQuery.isError ? (
        <Alert tone="error" title={`Could not load ${PluralTitle.toLowerCase()}`}>
          <p>
            {describeQueryError(listQuery.error, `Unable to load ${PluralTitle.toLowerCase()}.`)}
          </p>
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={() => void listQuery.refetch()}>
              Retry
            </Button>
          </div>
        </Alert>
      ) : listQuery.items.length === 0 ? (
        <EmptyState
          icon={isCategories ? <IconFolder className="h-5 w-5" /> : <IconTag className="h-5 w-5" />}
          title={`No ${PluralTitle.toLowerCase()} yet`}
          description={`Create your first ${singular} above to start organising your saved links.`}
        />
      ) : (
        <div className="space-y-3">
          <ul
            aria-label={PluralTitle}
            className="divide-y divide-border overflow-hidden rounded-2xl border border-ink/20 bg-surface shadow-[3px_3px_0_0_rgba(33,25,21,0.07)]"
          >
            {listQuery.items.map((item) => {
              const isEditing = editing?.id === item.id;
              return (
                <li key={item.id} className="p-4">
                  {isEditing ? (
                    <form onSubmit={handleRename} noValidate className="space-y-3">
                      {editError ? (
                        <Alert tone="error">
                          <p className="break-words">{editError}</p>
                        </Alert>
                      ) : null}
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <label htmlFor={`edit-${kind}-${item.id}`} className="sr-only">
                          New name for {item.name}
                        </label>
                        <TextInput
                          id={`edit-${kind}-${item.id}`}
                          type="text"
                          value={editName}
                          disabled={renameMutation.isPending}
                          onChange={(e) => setEditName(e.target.value)}
                          autoFocus
                        />
                        <div className="flex shrink-0 gap-2">
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            loading={renameMutation.isPending}
                          >
                            Save
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={renameMutation.isPending}
                            onClick={() => {
                              setEditing(null);
                              setEditError(null);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    </form>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="shrink-0 text-ink-muted">
                          {isCategories ? (
                            <IconFolder className="h-4 w-4" />
                          ) : (
                            <IconTag className="h-4 w-4" />
                          )}
                        </span>
                        <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Rename ${item.name}`}
                          onClick={() => {
                            setEditing(item);
                            setEditName(item.name);
                            setEditError(null);
                          }}
                        >
                          <IconEdit className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Delete ${item.name}`}
                          onClick={() => setDeleteTarget(item)}
                          className="text-ink-muted hover:bg-danger-subtle hover:text-danger"
                        >
                          <IconTrash className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {listQuery.hasNextPage ? (
            <div className="flex justify-center pt-1">
              <Button
                variant="secondary"
                size="sm"
                loading={listQuery.isFetchingNextPage}
                onClick={() => void listQuery.fetchNextPage()}
              >
                {listQuery.isFetchingNextPage ? "Loading more..." : "Load more"}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={`Delete ${singular}?`}
        description={
          deleteTarget
            ? `Deleting "${deleteTarget.name}" will unassign it from any links that use it. Your saved links themselves will be preserved.`
            : ""
        }
        confirmLabel={`Delete ${singular}`}
        cancelLabel="Cancel"
        destructive
        busy={deleteMutation.isPending}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget && !deleteMutation.isPending) {
            deleteMutation.mutate({
              id: deleteTarget.id,
              capturedGen: sessionGeneration,
              authContext: captureAuth(),
            });
          }
        }}
      />
    </div>
  );
}

export function CategoriesPage() {
  const { account } = useAuth();
  const listQuery = useCategoriesInfinite(account?.user.id ?? "");
  return <DictionaryManager kind="categories" listQuery={listQuery} />;
}

export function TagsPage() {
  const { account } = useAuth();
  const listQuery = useTagsInfinite(account?.user.id ?? "");
  return <DictionaryManager kind="tags" listQuery={listQuery} />;
}
