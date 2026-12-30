import {
  NOTE_MAX_BYTES,
  NOTE_MAX_CODE_POINTS,
  countCodePoints,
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
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ReminderFormFields } from "../components/reminders/ReminderFormFields.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../components/reminders/reminder-form-utils.js";
import { CategorySelect, TagSelector } from "../components/resources/ResourceFormFields.js";
import { Alert } from "../components/ui/Alert.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { FormField, TextArea, TextInput } from "../components/ui/Field.js";
import { IconChevronLeft, IconClock, IconLink } from "../components/ui/Icons.js";
import { useAuth } from "../auth-hooks.js";
import {
  useCategoriesInfinite,
  useMissingDictionaryEntries,
  useTagsInfinite,
} from "../lib/data-hooks.js";
import { useDirtyGuard } from "../lib/dirty-guard-hooks.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { beginActiveOperation, useTrackActiveOperation } from "../lib/pwa-update-safety.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, useAuthExpiryRedirect } from "../lib/query-utils.js";
import {
  getResourceDisplayTitle,
  mapApiErrorMessage,
  resourcesApi,
  type CreateResourceInput,
  type ResourceDetail,
} from "../lib/resources-api.js";
import { Link } from "../router.js";

interface SaveFieldErrors {
  url?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  note?: string | undefined;
}

export function SaveResourcePage() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const accountTimezone = account?.preferences.timezone || "UTC";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const { setDirty } = useDirtyGuard();

  const categoriesQuery = useCategoriesInfinite(userId);
  const tagsQuery = useTagsInfinite(userId);

  const [url, setUrl] = useState("");
  const [showDetails, setShowDetails] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [showReminder, setShowReminder] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );
  const [reminderError, setReminderError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SaveFieldErrors>({});
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [savedResource, setSavedResource] = useState<ResourceDetail | null>(null);

  const categoryById = useMissingDictionaryEntries(
    userId,
    "categories",
    categoryId ? [categoryId] : [],
    categoriesQuery.byId,
  );
  const tagById = useMissingDictionaryEntries(userId, "tags", tagIds, tagsQuery.byId);

  const hasReminderInput = Boolean(
    reminderDraft.localDate.trim() || reminderDraft.localTime.trim(),
  );
  const isDirty = Boolean(
    url.trim() ||
    title.trim() ||
    description.trim() ||
    categoryId ||
    tagIds.length ||
    note.trim() ||
    hasReminderInput,
  );

  useEffect(() => {
    setDirty(isDirty);
    return () => setDirty(false);
  }, [isDirty, setDirty]);
  useTrackActiveOperation("save-resource-submit", submitting);

  const handleReset = () => {
    setUrl("");
    setTitle("");
    setDescription("");
    setCategoryId("");
    setTagIds([]);
    setNote("");
    setReminderDraft(createEmptyReminderDraft(accountTimezone));
    setReminderError(null);
    setError(null);
    setFieldErrors({});
    setDuplicateId(null);
    setSavedResource(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setError(null);
    setFieldErrors({});
    setReminderError(null);
    setDuplicateId(null);
    setSavedResource(null);

    const nextFieldErrors: SaveFieldErrors = {};
    const urlCheck = validateAndNormalizeResourceUrl(url);
    if (!urlCheck.valid) {
      nextFieldErrors.url = urlCheck.error;
    }

    const titleCheck =
      title.length > 0
        ? validateOptionalResourceText(title, RESOURCE_TITLE_MAX_LENGTH, {
            allowMultiline: false,
            fieldLabel: "Title",
          })
        : { valid: true as const, value: null };
    if (!titleCheck.valid) {
      nextFieldErrors.title = titleCheck.error;
    }

    const descCheck =
      description.length > 0
        ? validateOptionalResourceText(description, RESOURCE_DESCRIPTION_MAX_LENGTH, {
            allowMultiline: true,
            fieldLabel: "Description",
          })
        : { valid: true as const, value: null };
    if (!descCheck.valid) {
      nextFieldErrors.description = descCheck.error;
    }

    if (note.length > 0) {
      if (utf8ByteLength(note) > NOTE_MAX_BYTES) {
        nextFieldErrors.note = `Private note must be ${NOTE_MAX_BYTES} UTF-8 bytes or fewer.`;
      } else if (validateNoteText(note) === null) {
        nextFieldErrors.note = `Private note must contain visible text and be ${NOTE_MAX_CODE_POINTS} characters or fewer without unsupported control characters.`;
      }
    }

    if (
      Object.keys(nextFieldErrors).length > 0 ||
      !urlCheck.valid ||
      !titleCheck.valid ||
      !descCheck.valid
    ) {
      setFieldErrors(nextFieldErrors);
      setError("Please review the highlighted fields before saving.");
      if (nextFieldErrors.title || nextFieldErrors.description || nextFieldErrors.note) {
        setShowDetails(true);
      }
      return;
    }

    let reminderPayload:
      | {
          localDate: string;
          localTime: string;
          expectedTimezone: string;
          disambiguation?: "earlier" | "later";
          expectedOffsetMinutes?: number;
        }
      | undefined;
    if (hasReminderInput) {
      const remCheck = validateReminderDraftForSubmit(reminderDraft, accountTimezone);
      if (!remCheck.ok) {
        setReminderError(remCheck.message);
        setShowReminder(true);
        setError("Please review the reminder schedule before saving.");
        return;
      }
      reminderPayload = remCheck.payload;
    }

    // Preserve the validated original URL input; the API normalises separately for duplicate checks.
    const payload: CreateResourceInput = {
      url: urlCheck.originalUrl,
      ...(titleCheck.value !== null ? { title: titleCheck.value } : {}),
      ...(descCheck.value !== null ? { description: descCheck.value } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(tagIds.length > 0 ? { tagIds } : {}),
      ...(note.length > 0 ? { note } : {}),
      ...(reminderPayload ? { reminder: reminderPayload } : {}),
    };

    const capturedGen = sessionGeneration;
    submittingRef.current = true;
    const releaseSubmit = beginActiveOperation("save-resource-submit");
    setSubmitting(true);
    try {
      const res = await resourcesApi.create(payload);

      if (!isCurrentSession(capturedGen)) {
        return;
      }

      if (res.status === 401 || res.errorCode === "SESSION_CONTEXT_MISMATCH") {
        handleAuthExpiry(new ApiRequestError(res), capturedGen);
        return;
      }
      if (!res.ok || !res.data) {
        if (res.errorCode === "RESOURCE_DUPLICATE") {
          setDuplicateId(res.existingResourceId ?? null);
          setError("This link is already in your library.");
          return;
        }
        setError(mapApiErrorMessage(res, "Unable to save this link right now."));
        return;
      }

      void invalidateRelatedResources(queryClient, userId);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, res.data.id), res.data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        invalidateDashboard(queryClient, userId),
        ...(res.data.activeReminder
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) })]
          : []),
      ]);
      if (!isCurrentSession(capturedGen)) return;
      setDirty(false);
      setSavedResource(res.data);
      setUrl("");
      setTitle("");
      setDescription("");
      setCategoryId("");
      setTagIds([]);
      setNote("");
      setReminderDraft(createEmptyReminderDraft(accountTimezone));
      setReminderError(null);
      setShowReminder(false);
    } finally {
      submittingRef.current = false;
      if (isCurrentSession(capturedGen)) {
        setSubmitting(false);
      }
      releaseSubmit();
    }
  };

  const noteCodePoints = countCodePoints(note);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          to="/app"
          className="inline-flex items-center gap-1 rounded text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <IconChevronLeft />
          <span>Back to Library</span>
        </Link>
        <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
          Save a link
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Paste any http or https URL. SaveDue stores it right away—even without optional details.
        </p>
      </div>

      {savedResource ? (
        <Alert tone="success" title="Link saved to your library">
          <p className="break-words">{getResourceDisplayTitle(savedResource)}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link
              to={`/app/resources/${savedResource.id}`}
              className={buttonClassName({ variant: "primary", size: "sm" })}
            >
              View saved link
            </Link>
            <Link to="/app" className={buttonClassName({ variant: "secondary", size: "sm" })}>
              Go to Library
            </Link>
            <Button variant="ghost" size="sm" onClick={() => setSavedResource(null)}>
              Save another
            </Button>
          </div>
        </Alert>
      ) : null}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        className="space-y-5 rounded-2xl border-2 border-ink bg-surface p-5 shadow-[4px_4px_0_0_var(--color-ink)] sm:p-6"
      >
        {error ? (
          <Alert tone={duplicateId ? "warning" : "error"}>
            <p>{error}</p>
            {duplicateId ? (
              <div className="mt-2">
                <Link
                  to={`/app/resources/${duplicateId}`}
                  className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
                >
                  Open existing link
                </Link>
              </div>
            ) : null}
          </Alert>
        ) : null}

        <FormField
          id="save-url"
          label="Link URL"
          required
          {...(fieldErrors.url ? { error: fieldErrors.url } : {})}
          hint="Only public http:// and https:// URLs are accepted. Your link is saved immediately, and SaveDue tries to fetch the page title and details in the background for standard links without query parameters."
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="url"
              inputMode="url"
              placeholder="https://example.com/article"
              autoComplete="off"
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

        <div className="border-t border-border pt-4">
          <button
            type="button"
            aria-expanded={showDetails}
            aria-controls="save-optional-details"
            onClick={() => setShowDetails((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <IconLink className="h-4 w-4" />
            <span>
              {showDetails ? "Hide optional details" : "Add title, note, category or tags"}
            </span>
          </button>

          {showDetails ? (
            <div id="save-optional-details" className="mt-4 space-y-4">
              <FormField
                id="save-title"
                label="Title"
                {...(fieldErrors.title ? { error: fieldErrors.title } : {})}
                hint={`Optional · up to ${RESOURCE_TITLE_MAX_LENGTH} characters`}
              >
                {(ariaProps) => (
                  <TextInput
                    {...ariaProps}
                    type="text"
                    placeholder="Readable title for this link"
                    hasError={Boolean(fieldErrors.title)}
                    disabled={submitting}
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      if (fieldErrors.title) {
                        setFieldErrors((prev) => ({ ...prev, title: undefined }));
                      }
                    }}
                  />
                )}
              </FormField>

              <FormField
                id="save-description"
                label="Description"
                {...(fieldErrors.description ? { error: fieldErrors.description } : {})}
                hint={`Optional · up to ${RESOURCE_DESCRIPTION_MAX_LENGTH} characters`}
              >
                {(ariaProps) => (
                  <TextArea
                    {...ariaProps}
                    rows={3}
                    placeholder="Short summary of what this resource covers"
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
                id="save-category"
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
                idPrefix="save"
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
                id="save-note"
                label="Private note"
                {...(fieldErrors.note ? { error: fieldErrors.note } : {})}
                hint={`Plain text only · ${noteCodePoints} / ${NOTE_MAX_CODE_POINTS} characters`}
              >
                {(ariaProps) => (
                  <TextArea
                    {...ariaProps}
                    rows={4}
                    placeholder="Why are you saving this? What do you want to check later?"
                    hasError={Boolean(fieldErrors.note)}
                    disabled={submitting}
                    value={note}
                    onChange={(e) => {
                      setNote(e.target.value);
                      if (fieldErrors.note) {
                        setFieldErrors((prev) => ({ ...prev, note: undefined }));
                      }
                    }}
                  />
                )}
              </FormField>
            </div>
          ) : null}
        </div>

        <div className="border-t border-border pt-4">
          <button
            type="button"
            aria-expanded={showReminder}
            aria-controls="save-optional-reminder"
            onClick={() => setShowReminder((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <IconClock className="h-4 w-4" />
            <span>
              {showReminder ? "Hide revisit reminder" : "Set an optional revisit reminder"}
            </span>
          </button>

          {showReminder ? (
            <div
              id="save-optional-reminder"
              className="mt-4 rounded-lg border border-border bg-surface-subtle/40 p-4"
            >
              <ReminderFormFields
                idPrefix="save-rem"
                draft={reminderDraft}
                accountTimezone={accountTimezone}
                onChange={(next) => {
                  setReminderDraft(next);
                  setReminderError(null);
                }}
                disabled={submitting}
                error={reminderError}
                showClear
              />
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button type="submit" variant="primary" loading={submitting}>
            {submitting ? "Saving..." : "Save link"}
          </Button>
          {isDirty ? (
            <Button variant="ghost" disabled={submitting} onClick={handleReset}>
              Clear form
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
