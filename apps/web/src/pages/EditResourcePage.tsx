import {
  NOTE_MAX_BYTES,
  NOTE_MAX_CODE_POINTS,
  countCodePoints,
  isUuid,
  validateNoteText,
} from "@saved-resources/shared/organisation-validation";
import {
  RESOURCE_DESCRIPTION_MAX_LENGTH,
  RESOURCE_TITLE_MAX_LENGTH,
  utf8ByteLength,
  validateAndNormalizeResourceUrl,
  validateOptionalResourceText,
} from "@saved-resources/shared/resource-url";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CategorySelect, TagSelector } from "../components/resources/ResourceFormFields.js";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { FormField, TextArea, TextInput } from "../components/ui/Field.js";
import { IconChevronLeft } from "../components/ui/Icons.js";
import { Skeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import type { CapturedAuthContext } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import {
  describeQueryError,
  useCategoriesInfinite,
  useMissingDictionaryEntries,
  useResourceDetail,
  useTagsInfinite,
} from "../lib/data-hooks.js";
import { useDirtyGuard } from "../lib/dirty-guard-hooks.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { beginActiveOperation, useTrackActiveOperation } from "../lib/pwa-update-safety.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, useAuthExpiryRedirect } from "../lib/query-utils.js";
import {
  isResourceArchived,
  mapApiErrorMessage,
  resourcesApi,
  type ResourceDetail,
  type UpdateResourceInput,
} from "../lib/resources-api.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

type FieldKey =
  "url" | "title" | "description" | "categoryId" | "tagIds" | "note" | "isFavourite" | "status";

type ResolutionChoice = "server" | "draft";

interface EditFieldErrors {
  url?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  note?: string | undefined;
}

const FIELD_LABELS: Record<FieldKey, string> = {
  url: "Link URL",
  title: "Title",
  description: "Description",
  categoryId: "Category",
  tagIds: "Tags",
  note: "Private note",
  isFavourite: "Favourite",
  status: "Archive status",
};

function sameTagSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

function getResourceField(r: ResourceDetail, key: FieldKey): string | boolean | string[] | null {
  switch (key) {
    case "url":
      return r.originalUrl;
    case "title":
      return r.title;
    case "description":
      return r.description;
    case "categoryId":
      return r.categoryId;
    case "tagIds":
      return r.tagIds;
    case "note":
      return r.note;
    case "isFavourite":
      return r.isFavourite;
    case "status":
      return r.status;
  }
}

function equalField(
  key: FieldKey,
  a: string | boolean | string[] | null,
  b: string | boolean | string[] | null,
): boolean {
  if (key === "tagIds") {
    return sameTagSet(a as string[], b as string[]);
  }
  return a === b;
}

function formatFieldDisplay(
  key: FieldKey,
  value: string | boolean | string[] | null,
  categoryNames: Map<string, { name: string }>,
  tagNames: Map<string, { name: string }>,
): string {
  if (key === "isFavourite") return value ? "Favourite" : "Not favourite";
  if (key === "status") return value === "archived" ? "Archived" : "Active";
  if (key === "categoryId") {
    if (!value) return "(none)";
    return categoryNames.get(value as string)?.name ?? "Assigned category";
  }
  if (key === "tagIds") {
    const ids = value as string[];
    if (ids.length === 0) return "(none)";
    return ids.map((id) => tagNames.get(id)?.name ?? "Tag").join(", ");
  }
  if (value === null || value === "") return "(empty)";
  return String(value);
}

function EditResourceForm({ initial, userId }: { initial: ResourceDetail; userId: string }) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const sessionId = account?.session.id ?? "";
  const captureAuth = (): CapturedAuthContext | null =>
    userId && sessionId ? { userId, sessionId, generation: sessionGeneration } : null;
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const { setDirty } = useDirtyGuard();
  const toast = useToast();

  const categoriesQuery = useCategoriesInfinite(userId);
  const tagsQuery = useTagsInfinite(userId);

  const [snapshot, setSnapshot] = useState<ResourceDetail>(initial);
  const [latestServer, setLatestServer] = useState<ResourceDetail | null>(null);
  const [deletedElsewhere, setDeletedElsewhere] = useState(false);
  const [resolutions, setResolutions] = useState<Partial<Record<FieldKey, ResolutionChoice>>>({});

  const [url, setUrl] = useState(initial.originalUrl);
  const [title, setTitle] = useState(initial.title ?? "");
  const [description, setDescription] = useState(initial.description ?? "");
  const [categoryId, setCategoryId] = useState(initial.categoryId ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initial.tagIds);
  const [note, setNote] = useState(initial.note ?? "");
  const [isFavourite, setIsFavourite] = useState(initial.isFavourite);
  const [isArchived, setIsArchived] = useState(isResourceArchived(initial));

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [loadingLatest, setLoadingLatest] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<EditFieldErrors>({});
  const [conflict, setConflict] = useState(false);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);

  const referencedCategoryIds = useMemo(
    () =>
      [categoryId, snapshot.categoryId, latestServer?.categoryId].filter((id): id is string =>
        Boolean(id),
      ),
    [categoryId, snapshot.categoryId, latestServer?.categoryId],
  );
  const referencedTagIds = useMemo(
    () => [...tagIds, ...snapshot.tagIds, ...(latestServer?.tagIds ?? [])],
    [tagIds, snapshot.tagIds, latestServer?.tagIds],
  );

  const categoryById = useMissingDictionaryEntries(
    userId,
    "categories",
    referencedCategoryIds,
    categoriesQuery.byId,
  );
  const tagById = useMissingDictionaryEntries(userId, "tags", referencedTagIds, tagsQuery.byId);

  const isDirty =
    url !== snapshot.originalUrl ||
    title !== (snapshot.title ?? "") ||
    description !== (snapshot.description ?? "") ||
    categoryId !== (snapshot.categoryId ?? "") ||
    !sameTagSet(tagIds, snapshot.tagIds) ||
    note !== (snapshot.note ?? "") ||
    isFavourite !== snapshot.isFavourite ||
    isArchived !== isResourceArchived(snapshot);

  useEffect(() => {
    setDirty(isDirty);
    return () => setDirty(false);
  }, [isDirty, setDirty]);
  useTrackActiveOperation("edit-resource-submit", submitting || loadingLatest);

  const draftValues = useMemo<Record<FieldKey, string | boolean | string[] | null>>(
    () => ({
      url,
      title: title.length > 0 ? title : null,
      description: description.length > 0 ? description : null,
      categoryId: categoryId.length > 0 ? categoryId : null,
      tagIds,
      note: note.length > 0 ? note : null,
      isFavourite,
      status: isArchived ? "archived" : "active",
    }),
    [url, title, description, categoryId, tagIds, note, isFavourite, isArchived],
  );

  const conflictAnalysis = useMemo(() => {
    if (!latestServer) return null;
    const keys: FieldKey[] = [
      "url",
      "title",
      "description",
      "categoryId",
      "tagIds",
      "note",
      "isFavourite",
      "status",
    ];
    const conflicting: FieldKey[] = [];
    const serverOnly: FieldKey[] = [];
    const draftOnly: FieldKey[] = [];

    for (const key of keys) {
      const baseVal = getResourceField(snapshot, key);
      const serverVal = getResourceField(latestServer, key);
      const draftVal = draftValues[key];
      const serverChanged = !equalField(key, baseVal, serverVal);
      const draftChanged = !equalField(key, baseVal, draftVal);
      if (serverChanged && draftChanged && !equalField(key, serverVal, draftVal)) {
        conflicting.push(key);
      } else if (serverChanged && !draftChanged) {
        serverOnly.push(key);
      } else if (!serverChanged && draftChanged) {
        draftOnly.push(key);
      }
    }
    return { conflicting, serverOnly, draftOnly };
  }, [draftValues, latestServer, snapshot]);

  const applyServerSnapshot = (target: ResourceDetail) => {
    setSnapshot(target);
    setLatestServer(null);
    setConflict(false);
    setDeletedElsewhere(false);
    setResolutions({});
    setUrl(target.originalUrl);
    setTitle(target.title ?? "");
    setDescription(target.description ?? "");
    setCategoryId(target.categoryId ?? "");
    setTagIds(target.tagIds);
    setNote(target.note ?? "");
    setIsFavourite(target.isFavourite);
    setIsArchived(isResourceArchived(target));
    setError(null);
    setFieldErrors({});
  };

  const handleLoadLatestForReview = async () => {
    if (loadingLatest) return;
    const capturedGen = sessionGeneration;
    const authContext = captureAuth();
    const releaseLoad = beginActiveOperation("edit-resource-load-latest");
    setLoadingLatest(true);
    setError(null);
    try {
      const res = await resourcesApi.get(snapshot.id, undefined, authContext);
      if (!isCurrentSession(capturedGen)) return;

      if (res.status === 401 || res.errorCode === "SESSION_CONTEXT_MISMATCH") {
        handleAuthExpiry(new ApiRequestError(res), capturedGen);
        return;
      }
      if (res.status === 404) {
        setDeletedElsewhere(true);
        setLatestServer(null);
        setError(
          "This link was deleted in another tab or device. Your draft is still preserved below so you can copy any text you need.",
        );
        return;
      }
      if (!res.ok || !res.data) {
        setError(
          `${mapApiErrorMessage(res, "Unable to load the latest version.")} Your unsaved draft has been preserved.`,
        );
        return;
      }

      const latest = res.data;
      setLatestServer(latest);
      setDeletedElsewhere(false);
      setResolutions({});
      queryClient.setQueryData(queryKeys.resourceDetail(userId, latest.id), latest);
      setError(
        "Compare the changes below. Unrelated server changes are preserved automatically; choose how to handle any conflicting fields.",
      );
    } finally {
      if (isCurrentSession(capturedGen)) {
        setLoadingLatest(false);
      }
      releaseLoad();
    }
  };

  const validateDraft = ():
    | {
        ok: true;
        normalizedUrl: string;
        originalUrl: string;
        titleVal: string | null;
        descVal: string | null;
      }
    | { ok: false } => {
    const nextErrors: EditFieldErrors = {};
    const urlCheck = validateAndNormalizeResourceUrl(url);
    if (!urlCheck.valid) {
      nextErrors.url = urlCheck.error;
    }
    const titleCheck =
      title.length > 0
        ? validateOptionalResourceText(title, RESOURCE_TITLE_MAX_LENGTH, {
            allowMultiline: false,
            fieldLabel: "Title",
          })
        : { valid: true as const, value: null };
    if (!titleCheck.valid) {
      nextErrors.title = titleCheck.error;
    }
    const descCheck =
      description.length > 0
        ? validateOptionalResourceText(description, RESOURCE_DESCRIPTION_MAX_LENGTH, {
            allowMultiline: true,
            fieldLabel: "Description",
          })
        : { valid: true as const, value: null };
    if (!descCheck.valid) {
      nextErrors.description = descCheck.error;
    }
    if (note.length > 0) {
      if (utf8ByteLength(note) > NOTE_MAX_BYTES) {
        nextErrors.note = `Private note must be ${NOTE_MAX_BYTES} UTF-8 bytes or fewer.`;
      } else if (validateNoteText(note) === null) {
        nextErrors.note = `Private note must contain visible text and be ${NOTE_MAX_CODE_POINTS} characters or fewer without unsupported control characters.`;
      }
    }
    if (
      Object.keys(nextErrors).length > 0 ||
      !urlCheck.valid ||
      !titleCheck.valid ||
      !descCheck.valid
    ) {
      setFieldErrors(nextErrors);
      setError("Please review the highlighted fields before saving.");
      return { ok: false };
    }
    return {
      ok: true,
      normalizedUrl: urlCheck.normalisedUrl,
      originalUrl: urlCheck.originalUrl,
      titleVal: titleCheck.value,
      descVal: descCheck.value,
    };
  };

  const submitPatch = async (patch: UpdateResourceInput, baseForNoop: ResourceDetail) => {
    if (Object.keys(patch).length === 1) {
      setDirty(false);
      navigate(`/app/resources/${baseForNoop.id}`);
      return;
    }

    const capturedGen = sessionGeneration;
    const authContext = captureAuth();
    submittingRef.current = true;
    const releaseSubmit = beginActiveOperation("edit-resource-submit");
    setSubmitting(true);
    try {
      const res = await resourcesApi.update(baseForNoop.id, patch, authContext);

      if (!isCurrentSession(capturedGen)) return;

      if (res.status === 401 || res.errorCode === "SESSION_CONTEXT_MISMATCH") {
        handleAuthExpiry(new ApiRequestError(res), capturedGen);
        return;
      }
      if (res.status === 404) {
        setDeletedElsewhere(true);
        setConflict(true);
        setError(
          "This link was deleted in another tab or device. Your draft has been preserved below.",
        );
        return;
      }
      if (!res.ok || !res.data) {
        if (res.errorCode === "RESOURCE_VERSION_CONFLICT") {
          setConflict(true);
          setLatestServer(null);
          setResolutions({});
          setError(
            "This link was modified in another tab or device while you were editing. Your draft has been kept below—load the latest version to review and resolve changes.",
          );
          return;
        }
        if (res.errorCode === "RESOURCE_DUPLICATE") {
          setDuplicateId(res.existingResourceId ?? null);
          setError("Another link in your library already uses that URL.");
          return;
        }
        setError(mapApiErrorMessage(res, "Unable to save your changes right now."));
        return;
      }

      void invalidateRelatedResources(queryClient, userId);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, res.data.id), res.data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(capturedGen)) return;
      setDirty(false);
      toast.push("Changes saved.", "success");
      navigate(`/app/resources/${res.data.id}`, { replace: true });
    } finally {
      submittingRef.current = false;
      if (isCurrentSession(capturedGen)) {
        setSubmitting(false);
      }
      releaseSubmit();
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    setFieldErrors({});
    setDuplicateId(null);

    const validated = validateDraft();
    if (!validated.ok) return;

    const patch: UpdateResourceInput = { expectedVersion: snapshot.version };
    if (validated.originalUrl !== snapshot.originalUrl) {
      patch.url = validated.originalUrl;
    }
    if (validated.titleVal !== snapshot.title) {
      patch.title = validated.titleVal;
    }
    if (validated.descVal !== snapshot.description) {
      patch.description = validated.descVal;
    }
    if (categoryId !== (snapshot.categoryId ?? "")) {
      patch.categoryId = categoryId.length > 0 ? categoryId : null;
    }
    if (!sameTagSet(tagIds, snapshot.tagIds)) {
      patch.tagIds = tagIds;
    }
    if (note !== (snapshot.note ?? "")) {
      patch.note = note.length > 0 ? note : null;
    }
    if (isFavourite !== snapshot.isFavourite) {
      patch.isFavourite = isFavourite;
    }
    if (isArchived !== isResourceArchived(snapshot)) {
      patch.status = isArchived ? "archived" : "active";
    }

    await submitPatch(patch, snapshot);
  };

  const handleApplyResolved = async () => {
    if (!latestServer || !conflictAnalysis || submittingRef.current) return;
    setError(null);
    setFieldErrors({});
    setDuplicateId(null);

    // Require explicit selection for every conflicting field.
    const unresolved = conflictAnalysis.conflicting.filter((k) => !resolutions[k]);
    if (unresolved.length > 0) {
      setError("Choose whether to keep the server value or your draft for each conflicting field.");
      return;
    }

    // Validate draft only if at least one draft-sourced text field will be sent.
    const sendUrl = conflictAnalysis.draftOnly.includes("url") || resolutions.url === "draft";
    const sendTitle = conflictAnalysis.draftOnly.includes("title") || resolutions.title === "draft";
    const sendDesc =
      conflictAnalysis.draftOnly.includes("description") || resolutions.description === "draft";
    const sendNote = conflictAnalysis.draftOnly.includes("note") || resolutions.note === "draft";

    const validated = validateDraft();
    if (!validated.ok && (sendUrl || sendTitle || sendDesc || sendNote)) {
      return;
    }

    const patch: UpdateResourceInput = { expectedVersion: latestServer.version };
    const shouldUseDraft = (key: FieldKey) =>
      conflictAnalysis.draftOnly.includes(key) || resolutions[key] === "draft";

    if (
      shouldUseDraft("url") &&
      validated.ok &&
      validated.originalUrl !== latestServer.originalUrl
    ) {
      patch.url = validated.originalUrl;
    }
    if (shouldUseDraft("title") && validated.ok && validated.titleVal !== latestServer.title) {
      patch.title = validated.titleVal;
    }
    if (
      shouldUseDraft("description") &&
      validated.ok &&
      validated.descVal !== latestServer.description
    ) {
      patch.description = validated.descVal;
    }
    if (shouldUseDraft("categoryId")) {
      const next = categoryId.length > 0 ? categoryId : null;
      if (next !== latestServer.categoryId) patch.categoryId = next;
    }
    if (shouldUseDraft("tagIds") && !sameTagSet(tagIds, latestServer.tagIds)) {
      patch.tagIds = tagIds;
    }
    if (shouldUseDraft("note")) {
      const next = note.length > 0 ? note : null;
      if (next !== latestServer.note) patch.note = next;
    }
    if (shouldUseDraft("isFavourite") && isFavourite !== latestServer.isFavourite) {
      patch.isFavourite = isFavourite;
    }
    if (shouldUseDraft("status")) {
      const next = isArchived ? "archived" : "active";
      if (next !== latestServer.status) patch.status = next;
    }

    if (Object.keys(patch).length === 1) {
      applyServerSnapshot(latestServer);
      toast.push("Kept the latest saved version.", "info");
      return;
    }

    // Move base snapshot to latestServer only when explicitly applying resolved choices;
    // keep draft intact if the submission hits a second conflict.
    await submitPatch(patch, latestServer);
  };

  const allConflictsResolved = Boolean(
    conflictAnalysis && conflictAnalysis.conflicting.every((k) => Boolean(resolutions[k])),
  );

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          to={`/app/resources/${snapshot.id}`}
          className="inline-flex items-center gap-1 rounded text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <IconChevronLeft />
          <span>Back to link</span>
        </Link>
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Edit link
          </h1>
          {conflict ? (
            <span className="font-mono text-xs text-warning">
              Editing v{snapshot.version}
              {latestServer ? ` · Latest v${latestServer.version}` : ""}
            </span>
          ) : null}
        </div>
      </div>

      {conflict && latestServer && conflictAnalysis ? (
        <section
          aria-labelledby="conflict-review-heading"
          className="space-y-4 rounded-xl border border-warning-border bg-warning-subtle p-5"
        >
          <div>
            <h2 id="conflict-review-heading" className="text-base font-semibold text-warning">
              Review version conflict
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
              Someone updated this link while you were editing. Your full draft below has been
              preserved.
            </p>
          </div>

          {conflictAnalysis.serverOnly.length > 0 ? (
            <div className="rounded-lg border border-border bg-surface p-3.5 text-sm">
              <p className="font-medium text-ink">
                Updated elsewhere (will be preserved automatically):
              </p>
              <ul className="mt-1.5 space-y-1 text-xs text-ink-secondary">
                {conflictAnalysis.serverOnly.map((key) => (
                  <li key={key} className="break-words">
                    <span className="font-medium text-ink">{FIELD_LABELS[key]}:</span>{" "}
                    {formatFieldDisplay(
                      key,
                      getResourceField(latestServer, key),
                      categoryById,
                      tagById,
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {conflictAnalysis.draftOnly.length > 0 ? (
            <div className="rounded-lg border border-border bg-surface p-3.5 text-sm">
              <p className="font-medium text-ink">Your changes (will be kept):</p>
              <ul className="mt-1.5 space-y-1 text-xs text-ink-secondary">
                {conflictAnalysis.draftOnly.map((key) => (
                  <li key={key} className="break-words">
                    <span className="font-medium text-ink">{FIELD_LABELS[key]}:</span>{" "}
                    {formatFieldDisplay(key, draftValues[key], categoryById, tagById)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {conflictAnalysis.conflicting.length > 0 ? (
            <div className="space-y-3">
              {conflictAnalysis.conflicting.map((key) => (
                <fieldset
                  key={key}
                  className="space-y-2 rounded-lg border border-warning-border bg-surface p-3.5"
                >
                  <legend className="px-1 text-sm font-semibold text-ink">
                    {FIELD_LABELS[key]}
                  </legend>
                  <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-secondary">
                    <input
                      type="radio"
                      name={`resolve-${key}`}
                      value="server"
                      checked={resolutions[key] === "server"}
                      onChange={() => setResolutions((prev) => ({ ...prev, [key]: "server" }))}
                      className="mt-0.5 accent-accent"
                    />
                    <span className="break-words">
                      <strong className="text-ink">Keep server value:</strong>{" "}
                      {formatFieldDisplay(
                        key,
                        getResourceField(latestServer, key),
                        categoryById,
                        tagById,
                      )}
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-secondary">
                    <input
                      type="radio"
                      name={`resolve-${key}`}
                      value="draft"
                      checked={resolutions[key] === "draft"}
                      onChange={() => setResolutions((prev) => ({ ...prev, [key]: "draft" }))}
                      className="mt-0.5 accent-accent"
                    />
                    <span className="break-words">
                      <strong className="text-ink">Keep my draft:</strong>{" "}
                      {formatFieldDisplay(key, draftValues[key], categoryById, tagById)}
                    </span>
                  </label>
                </fieldset>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2.5 pt-1">
            <Button
              variant="primary"
              size="sm"
              disabled={!allConflictsResolved}
              loading={submitting}
              onClick={() => void handleApplyResolved()}
            >
              Apply resolved changes
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={() => {
                applyServerSnapshot(latestServer);
                toast.push("Discarded draft and loaded latest server version.", "info");
              }}
            >
              Discard draft & keep server
            </Button>
          </div>
        </section>
      ) : null}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        className="space-y-5 rounded-2xl border border-ink/20 bg-surface p-5 shadow-[4px_4px_0_0_rgba(33,25,21,0.08)] sm:p-6"
      >
        {error ? (
          <Alert tone={conflict || duplicateId || deletedElsewhere ? "warning" : "error"}>
            <p>{error}</p>
            {conflict && !latestServer && !deletedElsewhere ? (
              <div className="mt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={loadingLatest}
                  onClick={() => void handleLoadLatestForReview()}
                >
                  Load latest version to compare
                </Button>
              </div>
            ) : null}
            {duplicateId ? (
              <div className="mt-2">
                <Link
                  to={`/app/resources/${duplicateId}`}
                  className="font-medium text-accent underline underline-offset-2"
                >
                  Open existing link
                </Link>
              </div>
            ) : null}
            {deletedElsewhere ? (
              <div className="mt-3">
                <Link to="/app" className={buttonClassName({ variant: "secondary", size: "sm" })}>
                  Return to Library
                </Link>
              </div>
            ) : null}
          </Alert>
        ) : null}

        <FormField
          id="edit-url"
          label="Link URL"
          required
          {...(fieldErrors.url ? { error: fieldErrors.url } : {})}
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="url"
              required
              hasError={Boolean(fieldErrors.url)}
              disabled={submitting}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (fieldErrors.url) setFieldErrors((prev) => ({ ...prev, url: undefined }));
              }}
            />
          )}
        </FormField>

        <FormField
          id="edit-title"
          label="Title"
          {...(fieldErrors.title ? { error: fieldErrors.title } : {})}
          hint="Leave blank to use the website domain."
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="text"
              hasError={Boolean(fieldErrors.title)}
              disabled={submitting}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (fieldErrors.title) setFieldErrors((prev) => ({ ...prev, title: undefined }));
              }}
            />
          )}
        </FormField>

        <FormField
          id="edit-description"
          label="Description"
          {...(fieldErrors.description ? { error: fieldErrors.description } : {})}
          hint={`Optional · up to ${RESOURCE_DESCRIPTION_MAX_LENGTH} characters`}
        >
          {(ariaProps) => (
            <TextArea
              {...ariaProps}
              rows={3}
              hasError={Boolean(fieldErrors.description)}
              disabled={submitting}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (fieldErrors.description) {
                  setFieldErrors((prev) => ({ ...prev, description: undefined }));
                }
              }}
            />
          )}
        </FormField>

        <CategorySelect
          id="edit-category"
          value={categoryId}
          onChange={setCategoryId}
          categories={categoriesQuery.items}
          resolvedById={categoryById}
          disabled={submitting}
          hasNextPage={categoriesQuery.hasNextPage}
          isFetchingNextPage={categoriesQuery.isFetchingNextPage}
          onLoadMore={() => void categoriesQuery.fetchNextPage()}
        />

        <TagSelector
          idPrefix="edit"
          selectedIds={tagIds}
          onChange={setTagIds}
          tags={tagsQuery.items}
          resolvedById={tagById}
          disabled={submitting}
          hasNextPage={tagsQuery.hasNextPage}
          isFetchingNextPage={tagsQuery.isFetchingNextPage}
          onLoadMore={() => void tagsQuery.fetchNextPage()}
        />

        <FormField
          id="edit-note"
          label="Private note"
          {...(fieldErrors.note ? { error: fieldErrors.note } : {})}
          hint={`Plain text only · ${countCodePoints(note)} / ${NOTE_MAX_CODE_POINTS} characters. Clear to remove the note.`}
        >
          {(ariaProps) => (
            <TextArea
              {...ariaProps}
              rows={5}
              hasError={Boolean(fieldErrors.note)}
              disabled={submitting}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                if (fieldErrors.note) setFieldErrors((prev) => ({ ...prev, note: undefined }));
              }}
            />
          )}
        </FormField>

        <div className="flex flex-wrap gap-5 border-t border-border pt-4">
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={isFavourite}
              disabled={submitting}
              onChange={(e) => setIsFavourite(e.target.checked)}
              className="h-4 w-4 rounded border-border-strong accent-accent"
            />
            <span>Favourite</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={isArchived}
              disabled={submitting}
              onChange={(e) => setIsArchived(e.target.checked)}
              className="h-4 w-4 rounded border-border-strong accent-accent"
            />
            <span>Archived</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={deletedElsewhere || conflict}
          >
            {submitting ? "Saving..." : "Save changes"}
          </Button>
          <Link
            to={`/app/resources/${snapshot.id}`}
            className={buttonClassName({ variant: "secondary" })}
          >
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}

export function EditResourcePage({ resourceId }: { resourceId: string }) {
  const { account } = useAuth();
  const userId = account?.user.id ?? "";
  const validId = isUuid(resourceId);
  const detailQuery = useResourceDetail(userId, resourceId, validId);

  if (!validId) {
    return (
      <div className="mx-auto max-w-2xl">
        <EmptyState
          title="Link not found"
          description="The requested link address is not valid."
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
      <div role="status" aria-live="polite" className="mx-auto max-w-2xl space-y-4">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="mx-auto max-w-2xl">
        <Alert tone="error" title="Could not load link for editing">
          <p>{describeQueryError(detailQuery.error, "This link may have been deleted.")}</p>
          <div className="mt-3">
            <Link to="/app" className={buttonClassName({ variant: "secondary", size: "sm" })}>
              Back to Library
            </Link>
          </div>
        </Alert>
      </div>
    );
  }

  return <EditResourceForm key={detailQuery.data.id} initial={detailQuery.data} userId={userId} />;
}
