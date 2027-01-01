import {
  CAPTURE_ROUTE_PATH,
  parseCaptureFragment,
  validateCapturableUrl,
  type CaptureFragmentParseResult,
} from "@saved-resources/shared/capture-handoff";
import { APP_DISPLAY_NAME, SESSION_CONTEXT_MISMATCH_CODE } from "@saved-resources/shared/constants";
import {
  NOTE_MAX_BYTES,
  NOTE_MAX_CODE_POINTS,
  countCodePoints,
  validateNoteText,
} from "@saved-resources/shared/organisation-validation";
import { utf8ByteLength } from "@saved-resources/shared/resource-url";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { captureExpectedAuthContext } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../components/reminders/reminder-form-utils.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { FormField, TextArea, TextInput } from "../components/ui/Field.js";
import {
  BrandMark,
  IconClock,
  IconEdit,
  IconExternalLink,
  IconTag,
} from "../components/ui/Icons.js";
import {
  useCategoriesInfinite,
  useMissingDictionaryEntries,
  useTagsInfinite,
} from "../lib/data-hooks.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { useDirtyGuard } from "../lib/dirty-guard-hooks.js";
import { UserQueryProvider } from "../lib/query-client.js";
import { queryKeys } from "../lib/query-keys.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import {
  getResourceDisplayTitle,
  mapApiErrorMessage,
  resourcesApi,
  type CreateResourceInput,
  type ResourceDetail,
} from "../lib/resources-api.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

const ReminderFormFields = lazy(() =>
  import("../components/reminders/ReminderFormFields.js").then((m) => ({
    default: m.ReminderFormFields,
  })),
);

const CategorySelect = lazy(() =>
  import("../components/resources/ResourceFormFields.js").then((m) => ({
    default: m.CategorySelect,
  })),
);

const TagSelector = lazy(() =>
  import("../components/resources/ResourceFormFields.js").then((m) => ({
    default: m.TagSelector,
  })),
);

function getCurrentOrigin(): string {
  return typeof window !== "undefined" ? window.location.origin : "https://savedue.online";
}

function readInitialCaptureHandoff(): CaptureFragmentParseResult {
  if (typeof window === "undefined") {
    return { kind: "empty" };
  }
  return parseCaptureFragment(window.location.hash, {
    saveDueOrigin: window.location.origin,
  });
}

function detectQueryParams(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).search.length > 1;
  } catch {
    return trimmed.includes("?");
  }
}

function tryCloseWindow(): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.close();
    return window.closed;
  } catch {
    return false;
  }
}

function CaptureShell({
  children,
  subtitle = "Save a link to your library",
}: {
  children: React.ReactNode;
  subtitle?: string;
}) {
  return (
    <div className="min-h-screen bg-bg px-3 py-4 text-ink sm:px-4 sm:py-6">
      <div className="mx-auto w-full max-w-md space-y-4">
        <header className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark className="h-8 w-8 shrink-0" />
            <div className="min-w-0">
              <h1
                tabIndex={-1}
                className="font-display text-xl leading-tight font-extrabold tracking-tight text-ink"
              >
                {APP_DISPLAY_NAME}
              </h1>
              <p className="truncate text-xs text-ink-secondary">{subtitle}</p>
            </div>
          </div>
          <Badge tone="neutral">Quick capture</Badge>
        </header>

        <main className="rounded-2xl border-2 border-ink bg-surface p-4 shadow-[4px_4px_0_0_var(--color-ink)] sm:p-5">
          {children}
        </main>
      </div>
    </div>
  );
}

function urlsMatchForCapture(a: string, b: string): boolean {
  const norm = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      parsed.hash = "";
      return parsed.href;
    } catch {
      return trimmed;
    }
  };
  return norm(a) === norm(b);
}

function AuthenticatedCaptureForm({
  userId,
  sessionId,
  accountTimezone,
  initialUrl,
  initialTitle,
  handoffNotice,
  accountSwitchedNotice,
  onClearAccountSwitchedNotice,
}: {
  userId: string;
  sessionId: string;
  accountTimezone: string;
  initialUrl: string;
  initialTitle: string;
  handoffNotice: string | null;
  accountSwitchedNotice: boolean;
  onClearAccountSwitchedNotice: () => void;
}) {
  const { isCurrentSession, clearAccount, handleContextMismatch } = useAuth();
  const { navigate } = useRouter();
  const { setDirty } = useDirtyGuard();
  const queryClient = useQueryClient();

  const notePanelId = useId();
  const orgPanelId = useId();
  const reminderPanelId = useId();
  const submittingRef = useRef(false);

  const [url, setUrl] = useState(initialUrl);
  const [title, setTitle] = useState(initialTitle);
  const [titleSourceUrl, setTitleSourceUrl] = useState<string | null>(() =>
    initialTitle && initialUrl ? initialUrl : null,
  );
  const [isCapturedSuggestion, setIsCapturedSuggestion] = useState(() => Boolean(initialTitle));
  const [hasEditedTitle, setHasEditedTitle] = useState(false);
  const [capturedTitleClearedNotice, setCapturedTitleClearedNotice] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [orgOpen, setOrgOpen] = useState(false);
  const [categoryId, setCategoryId] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );

  const [submitting, setSubmitting] = useState(false);
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [error, setError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [savedResource, setSavedResource] = useState<ResourceDetail | null>(null);
  const [closeBlockedNotice, setCloseBlockedNotice] = useState(false);

  // Lazy-fetch categories & tags only once the user expands "Category & tags".
  const categoriesQuery = useCategoriesInfinite(orgOpen ? userId : "");
  const tagsQuery = useTagsInfinite(orgOpen ? userId : "");
  const categoryById = useMissingDictionaryEntries(
    orgOpen ? userId : "",
    "categories",
    orgOpen && categoryId ? [categoryId] : [],
    categoriesQuery.byId,
  );
  const tagById = useMissingDictionaryEntries(
    orgOpen ? userId : "",
    "tags",
    orgOpen ? tagIds : [],
    tagsQuery.byId,
  );

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const hasReminderInput = Boolean(
    reminderDraft.localDate.trim() || reminderDraft.localTime.trim(),
  );
  const hasDraft = Boolean(
    !savedResource &&
    (url.trim() ||
      title.trim() ||
      hasEditedTitle ||
      note.trim() ||
      categoryId ||
      tagIds.length ||
      hasReminderInput),
  );
  const hasQueryParams = detectQueryParams(url);

  useEffect(() => {
    setDirty(hasDraft && !submitting);
    return () => setDirty(false);
  }, [hasDraft, submitting, setDirty]);

  const handleCloseClick = () => {
    if (tryCloseWindow()) return;
    if (savedResource) {
      navigate("/app/dashboard", { bypassDirty: true });
      return;
    }
    setCloseBlockedNotice(true);
  };

  const handleSaveAnother = () => {
    setSavedResource(null);
    setUrl("");
    setTitle("");
    setTitleSourceUrl(null);
    setIsCapturedSuggestion(false);
    setHasEditedTitle(false);
    setCapturedTitleClearedNotice(false);
    setNote("");
    setNoteOpen(false);
    setCategoryId("");
    setTagIds([]);
    setOrgOpen(false);
    setReminderDraft(createEmptyReminderDraft(accountTimezone));
    setReminderOpen(false);
    setError(null);
    setUrlError(null);
    setNoteError(null);
    setReminderError(null);
    setDuplicateId(null);
    setCloseBlockedNotice(false);
    onClearAccountSwitchedNotice();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current) return;

    setError(null);
    setUrlError(null);
    setNoteError(null);
    setReminderError(null);
    setDuplicateId(null);
    setCloseBlockedNotice(false);
    onClearAccountSwitchedNotice();

    // Re-apply full capture-specific validation (including sensitive SaveDue
    // routes across official, www., trailing-dot, encoded, and legacy Render hosts).
    const urlCheck = validateCapturableUrl(url, { saveDueOrigin: getCurrentOrigin() });
    if (!urlCheck.valid) {
      setUrlError(urlCheck.error);
    }

    let nextNoteError: string | null = null;
    if (note.length > 0) {
      if (utf8ByteLength(note) > NOTE_MAX_BYTES) {
        nextNoteError = `Private note must be ${NOTE_MAX_BYTES} UTF-8 bytes or fewer.`;
      } else if (validateNoteText(note) === null) {
        nextNoteError = `Private note must contain visible text and be ${NOTE_MAX_CODE_POINTS} characters or fewer without unsupported control characters.`;
      }
    }
    if (nextNoteError) {
      setNoteError(nextNoteError);
      setNoteOpen(true);
    }

    let reminderPayload: CreateResourceInput["reminder"] | undefined;
    if (hasReminderInput) {
      const remCheck = validateReminderDraftForSubmit(reminderDraft, accountTimezone);
      if (!remCheck.ok) {
        setReminderError(remCheck.message);
        setReminderOpen(true);
        if (!urlCheck.valid || nextNoteError) {
          setError("Please review the highlighted fields before saving.");
        }
        return;
      }
      reminderPayload = remCheck.payload;
    }

    if (!urlCheck.valid || nextNoteError) {
      return;
    }

    // Verify captured authentication context matches the rendered account before dispatch.
    const authContext = captureExpectedAuthContext();
    if (!authContext || authContext.userId !== userId || authContext.sessionId !== sessionId) {
      setError("Your session changed before saving. Please verify your account and try again.");
      return;
    }
    const capturedGen = authContext.generation;

    const trimmedTitle = title.trim();
    const shouldIncludeTitle =
      trimmedTitle.length > 0 &&
      (hasEditedTitle ||
        (isCapturedSuggestion &&
          titleSourceUrl !== null &&
          urlsMatchForCapture(urlCheck.originalUrl, titleSourceUrl)));
    const payload: CreateResourceInput = {
      url: urlCheck.originalUrl,
      ...(shouldIncludeTitle ? { title: trimmedTitle } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(tagIds.length > 0 ? { tagIds } : {}),
      ...(note.length > 0 ? { note } : {}),
      ...(reminderPayload ? { reminder: reminderPayload } : {}),
    };

    submittingRef.current = true;
    setSubmitting(true);
    try {
      let res;
      try {
        res = await resourcesApi.create(payload, authContext);
      } catch {
        if (isCurrentSession(capturedGen, userId, sessionId)) {
          setError(
            "Unable to reach SaveDue right now. Your draft is still here—check your connection and try again.",
          );
        }
        return;
      }

      if (res.contextMismatchHandled) {
        return;
      }
      if (!isCurrentSession(capturedGen, userId, sessionId)) {
        return;
      }

      if (res.status === 409 && res.errorCode === SESSION_CONTEXT_MISMATCH_CODE) {
        handleContextMismatch();
        return;
      }
      if (res.status === 401) {
        clearAccount();
        return;
      }
      if (!res.ok || !res.data) {
        if (res.errorCode === "RESOURCE_DUPLICATE") {
          setDuplicateId(res.existingResourceId ?? null);
          setError("You already saved this link.");
          return;
        }
        setError(
          mapApiErrorMessage(
            res,
            "Unable to save this link right now. Your draft is still here—please try again.",
          ),
        );
        return;
      }

      // Keep submitting lock active across cache invalidation and success transition.
      void invalidateRelatedResources(queryClient, userId);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, res.data.id), res.data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        invalidateDashboard(queryClient, userId),
        ...(res.data.activeReminder
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) })]
          : []),
      ]);

      if (!isCurrentSession(capturedGen, userId, sessionId)) {
        return;
      }
      setDirty(false);
      setSavedResource(res.data);
    } finally {
      submittingRef.current = false;
      if (isCurrentSession(capturedGen, userId, sessionId)) {
        setSubmitting(false);
      }
    }
  };

  if (savedResource) {
    return (
      <div className="space-y-4">
        <Alert tone="success" title="Link saved to your library">
          <p className="break-words">{getResourceDisplayTitle(savedResource)}</p>
        </Alert>

        <div className="flex flex-col gap-2">
          <Link
            to={`/app/resources/${encodeURIComponent(savedResource.id)}`}
            className={buttonClassName({ variant: "primary", fullWidth: true })}
          >
            Open in SaveDue
          </Link>
          <Button type="button" variant="secondary" fullWidth onClick={handleCloseClick}>
            Close window
          </Button>
          <Button type="button" variant="ghost" fullWidth onClick={handleSaveAnother}>
            Save another link
          </Button>
        </div>

        {closeBlockedNotice ? (
          <p role="status" className="text-center text-xs text-ink-muted">
            Your browser prevented closing this tab automatically. You can close it manually.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
      {accountSwitchedNotice ? (
        <Alert tone="warning" title="Signed-in account changed">
          <p className="text-xs leading-snug">
            The previous account&rsquo;s link, private note, category, tags, and reminder were
            cleared for safety. Enter a link below and click Save link to save it to this account.
          </p>
        </Alert>
      ) : null}

      {handoffNotice ? (
        <Alert tone="warning">
          <p className="text-xs leading-snug">{handoffNotice}</p>
        </Alert>
      ) : null}

      {isOffline ? (
        <Alert tone="warning" title="You appear to be offline">
          <p className="text-xs leading-snug">
            Reconnect to save this link. Your entered details stay on this screen while it remains
            open.
          </p>
        </Alert>
      ) : null}

      {error ? (
        <Alert tone={duplicateId ? "warning" : "error"}>
          <p className="text-xs leading-snug">{error}</p>
          {duplicateId ? (
            <p className="mt-1.5">
              <Link
                to={`/app/resources/${encodeURIComponent(duplicateId)}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-accent underline underline-offset-2 hover:text-accent-hover"
              >
                <span>Open existing saved link</span>
                <IconExternalLink className="h-3 w-3" />
              </Link>
            </p>
          ) : null}
        </Alert>
      ) : null}

      <FormField
        id="capture-url"
        label="Link URL"
        required
        {...(urlError ? { error: urlError } : {})}
        {...(hasQueryParams
          ? {
              hint: "Query parameters detected. Extraction will wait for your explicit privacy confirmation.",
            }
          : {})}
      >
        {(ariaProps) => (
          <TextInput
            {...ariaProps}
            name="url"
            type="url"
            inputMode="url"
            placeholder="https://example.com/article"
            autoComplete="url"
            disabled={submitting}
            value={url}
            onChange={(e) => {
              const nextUrl = e.target.value;
              setUrl(nextUrl);
              if (
                isCapturedSuggestion &&
                titleSourceUrl !== null &&
                !urlsMatchForCapture(nextUrl, titleSourceUrl)
              ) {
                setTitle("");
                setTitleSourceUrl(null);
                setIsCapturedSuggestion(false);
                setCapturedTitleClearedNotice(true);
              }
              if (error) setError(null);
              if (duplicateId) setDuplicateId(null);
              if (nextUrl.trim().length > 0) {
                const liveCheck = validateCapturableUrl(nextUrl, {
                  saveDueOrigin: getCurrentOrigin(),
                });
                setUrlError(
                  !liveCheck.valid && liveCheck.code === "SENSITIVE_SAVEDUE_PAGE"
                    ? liveCheck.error
                    : null,
                );
              } else {
                setUrlError(null);
              }
            }}
          />
        )}
      </FormField>

      <FormField
        id="capture-title"
        label="Title"
        hint={
          isCapturedSuggestion && title.trim().length > 0
            ? "Suggested from your browser tab for this link — edit it or clear to let SaveDue auto-title from the page."
            : capturedTitleClearedNotice && title.trim().length === 0
              ? "Suggested title cleared because the link URL changed. Leave blank to auto-title or enter a custom title."
              : hasEditedTitle && title.trim().length > 0
                ? "Custom title — edit or clear it to let SaveDue auto-title from this link."
                : "Optional — leave blank to let SaveDue generate a title automatically."
        }
      >
        {(ariaProps) => (
          <TextInput
            {...ariaProps}
            name="title"
            type="text"
            maxLength={300}
            placeholder="Optional — leave blank to auto-title"
            disabled={submitting}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setIsCapturedSuggestion(false);
              setTitleSourceUrl(null);
              setHasEditedTitle(true);
              setCapturedTitleClearedNotice(false);
              if (error) setError(null);
            }}
          />
        )}
      </FormField>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setNoteOpen((prev) => !prev)}
          aria-expanded={noteOpen}
          aria-controls={notePanelId}
          disabled={submitting}
          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-border-control bg-bg px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-55"
        >
          <IconEdit className="h-3.5 w-3.5" />
          <span>{noteOpen ? "Hide note" : "Add private note"}</span>
        </button>

        <button
          type="button"
          onClick={() => setOrgOpen((prev) => !prev)}
          aria-expanded={orgOpen}
          aria-controls={orgPanelId}
          disabled={submitting}
          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-border-control bg-bg px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-55"
        >
          <IconTag className="h-3.5 w-3.5" />
          <span>{orgOpen ? "Hide category & tags" : "Category & tags"}</span>
        </button>

        <button
          type="button"
          onClick={() => setReminderOpen((prev) => !prev)}
          aria-expanded={reminderOpen}
          aria-controls={reminderPanelId}
          disabled={submitting}
          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-border-control bg-bg px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-55"
        >
          <IconClock className="h-3.5 w-3.5" />
          <span>{reminderOpen ? "Hide reminder" : "Set reminder"}</span>
        </button>
      </div>

      {noteOpen ? (
        <div id={notePanelId} className="rounded-xl border border-border bg-bg/70 p-3">
          <FormField
            id="capture-note"
            label="Private note"
            {...(noteError ? { error: noteError } : {})}
            hint={`${countCodePoints(note)} / ${NOTE_MAX_CODE_POINTS} characters. Kept private to your account and excluded from AI processing.`}
          >
            {(ariaProps) => (
              <TextArea
                {...ariaProps}
                name="note"
                rows={3}
                placeholder="Why did you save this?"
                disabled={submitting}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  if (noteError) setNoteError(null);
                  if (error) setError(null);
                }}
              />
            )}
          </FormField>
        </div>
      ) : null}

      {orgOpen ? (
        <div id={orgPanelId} className="space-y-3 rounded-xl border border-border bg-bg/70 p-3">
          <Suspense
            fallback={
              <p className="text-xs text-ink-secondary" role="status">
                Loading categories and tags...
              </p>
            }
          >
            <CategorySelect
              id="capture-category"
              label="Category"
              value={categoryId}
              onChange={setCategoryId}
              categories={categoriesQuery.items}
              resolvedById={categoryById}
              hasNextPage={Boolean(categoriesQuery.hasNextPage)}
              isFetchingNextPage={categoriesQuery.isFetchingNextPage}
              onLoadMore={() => void categoriesQuery.fetchNextPage()}
              disabled={submitting}
            />
            <TagSelector
              idPrefix="capture"
              label="Tags"
              selectedIds={tagIds}
              onChange={setTagIds}
              tags={tagsQuery.items}
              resolvedById={tagById}
              hasNextPage={Boolean(tagsQuery.hasNextPage)}
              isFetchingNextPage={tagsQuery.isFetchingNextPage}
              onLoadMore={() => void tagsQuery.fetchNextPage()}
              disabled={submitting}
            />
          </Suspense>
        </div>
      ) : null}

      {reminderOpen ? (
        <div id={reminderPanelId} className="rounded-xl border border-border bg-bg/70 p-3">
          <Suspense
            fallback={
              <p className="text-xs text-ink-secondary" role="status">
                Loading reminder controls...
              </p>
            }
          >
            <ReminderFormFields
              idPrefix="capture-reminder"
              draft={reminderDraft}
              accountTimezone={accountTimezone}
              onChange={(next) => {
                setReminderDraft(next);
                if (reminderError) setReminderError(null);
                if (error) setError(null);
              }}
              disabled={submitting}
              error={reminderError}
              showClear
            />
          </Suspense>
        </div>
      ) : null}

      {submitting ? (
        <p role="status" aria-live="polite" className="text-xs text-ink-secondary">
          Saving your link… If SaveDue is waking up, this may take a few seconds.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" variant="primary" loading={submitting} className="flex-1">
          {submitting ? "Saving…" : "Save link"}
        </Button>
        <Button type="button" variant="secondary" disabled={submitting} onClick={handleCloseClick}>
          Cancel
        </Button>
      </div>

      {closeBlockedNotice ? (
        <p role="status" className="text-xs text-ink-muted">
          Your browser prevented closing this tab automatically.{" "}
          <Link to="/app/dashboard" className="font-semibold text-accent underline">
            Go to Dashboard
          </Link>{" "}
          or close this tab manually.
        </p>
      ) : null}

      <p className="text-[11px] leading-snug text-ink-muted">
        Unsaved details stay only in this window and are cleared if you close it.
      </p>
    </form>
  );
}

interface CaptureAuthState {
  hasBoundAccount: boolean;
  activeSessionIdentity: string | null;
  boundSeedUrl: string;
  boundSeedTitle: string;
  preAuthUrl: string;
  preAuthTitle: string;
  accountSwitched: boolean;
  sessionEndedCleared: boolean;
}

/**
 * First-party compact capture route (`/capture`) launched by the SaveDue
 * browser extension.
 *
 * Security invariants:
 * - Reads `window.location.hash` once into temporary React memory and promptly
 *   scrubs BOTH browser history AND router state via `navigate(..., { replace: true })`
 *   so dirty-navigation handling can never restore an already-scrubbed fragment.
 * - Preserves an initially captured URL strictly during first sign-in only;
 *   never appends captured URLs to `/sign-in?returnTo=...` or browser storage.
 * - Once associated with an authenticated account, ALL draft fields (including
 *   the URL) are account-bound and wiped on sign-out or any account/session change.
 */
export function CapturePage() {
  const { status, account, sessionGeneration, refresh } = useAuth();
  const { location, navigate } = useRouter();
  const [initialHandoff] = useState<CaptureFragmentParseResult>(() => readInitialCaptureHandoff());
  const [handoffNotice] = useState<string | null>(() =>
    initialHandoff.kind === "invalid_marker" || initialHandoff.kind === "rejected"
      ? initialHandoff.error
      : null,
  );
  const [checkingSession, setCheckingSession] = useState(false);

  const [captureAuth, setCaptureAuth] = useState<CaptureAuthState>(() => ({
    hasBoundAccount: false,
    activeSessionIdentity: null,
    boundSeedUrl: "",
    boundSeedTitle: "",
    preAuthUrl: initialHandoff.kind === "url" ? initialHandoff.url : "",
    preAuthTitle:
      initialHandoff.kind === "url" && initialHandoff.capturedTitle
        ? initialHandoff.capturedTitle
        : "",
    accountSwitched: false,
    sessionEndedCleared: false,
  }));

  // Scrub the `#url=...` fragment from BOTH actual browser history AND the
  // RouterProvider's in-memory location state so dirty-navigation bounces can
  // never restore a scrubbed capture fragment.
  useEffect(() => {
    if (location.hash || (typeof window !== "undefined" && window.location.hash.length > 0)) {
      navigate(CAPTURE_ROUTE_PATH, { replace: true, bypassDirty: true });
    }
  }, [location.hash, navigate]);

  const currentSessionIdentity =
    status === "authenticated" && account ? `${account.user.id}:${account.session.id}` : null;

  if (status === "authenticated" && currentSessionIdentity !== null) {
    if (!captureAuth.hasBoundAccount) {
      // First sign-in in this capture window: move the pre-auth URL once into the
      // bound account's form and clear `preAuthUrl` permanently.
      setCaptureAuth({
        hasBoundAccount: true,
        activeSessionIdentity: currentSessionIdentity,
        boundSeedUrl: captureAuth.preAuthUrl,
        boundSeedTitle: captureAuth.preAuthTitle,
        preAuthUrl: "",
        preAuthTitle: "",
        accountSwitched: false,
        sessionEndedCleared: false,
      });
    } else if (captureAuth.activeSessionIdentity !== currentSessionIdentity) {
      // Genuine account or session switch: wipe ALL previous draft state including URL & title.
      setCaptureAuth({
        hasBoundAccount: true,
        activeSessionIdentity: currentSessionIdentity,
        boundSeedUrl: "",
        boundSeedTitle: "",
        preAuthUrl: "",
        preAuthTitle: "",
        accountSwitched: true,
        sessionEndedCleared: false,
      });
    }
  } else if (
    status === "unauthenticated" &&
    captureAuth.hasBoundAccount &&
    !captureAuth.sessionEndedCleared
  ) {
    // Sign-out / expiry after an authenticated draft existed: clear all draft state including URL & title.
    setCaptureAuth({
      hasBoundAccount: true,
      activeSessionIdentity: null,
      boundSeedUrl: "",
      boundSeedTitle: "",
      preAuthUrl: "",
      preAuthTitle: "",
      accountSwitched: false,
      sessionEndedCleared: true,
    });
  }

  const handleContinueAfterSignIn = async () => {
    setCheckingSession(true);
    try {
      await refresh({ mode: "revalidate" });
    } finally {
      setCheckingSession(false);
    }
  };

  if (status === "loading") {
    return (
      <CaptureShell subtitle="Checking your session…">
        <p role="status" className="text-sm text-ink-secondary">
          Verifying your SaveDue session…
        </p>
      </CaptureShell>
    );
  }

  if (status !== "authenticated" || !account) {
    const displayedPendingUrl = captureAuth.hasBoundAccount ? "" : captureAuth.preAuthUrl;
    return (
      <CaptureShell subtitle="Sign in required">
        <div className="space-y-4">
          {captureAuth.sessionEndedCleared ? (
            <Alert tone="warning" title="Session ended">
              <p className="text-xs leading-snug">
                Your previous draft details, including the link URL, were cleared for safety. Sign
                in again to save a new link.
              </p>
            </Alert>
          ) : null}

          {handoffNotice ? (
            <Alert tone="warning">
              <p className="text-xs leading-snug">{handoffNotice}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <h2 className="font-display text-lg font-bold text-ink">Sign in to save this link</h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              Sign in using the regular SaveDue page in a new tab, then return here to review and
              confirm your save.
            </p>
          </div>

          {displayedPendingUrl ? (
            <div className="rounded-xl border border-border bg-bg p-3">
              <p className="text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
                Pending link (kept in this window only)
              </p>
              <p className="mt-1 break-all text-xs font-medium text-ink">{displayedPendingUrl}</p>
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            {/* Intentionally omit `returnTo` so captured URLs never enter auth URLs. */}
            <a
              href="/sign-in"
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClassName({ variant: "primary", fullWidth: true })}
            >
              <span>Sign in in new tab</span>
              <IconExternalLink className="h-3.5 w-3.5" />
            </a>
            <Button
              type="button"
              variant="secondary"
              fullWidth
              loading={checkingSession}
              onClick={() => void handleContinueAfterSignIn()}
            >
              {checkingSession ? "Checking…" : "I've signed in — continue"}
            </Button>
          </div>

          <p className="text-[11px] leading-snug text-ink-muted">
            SaveDue never saves automatically after sign-in and never passes your link through login
            URLs.
          </p>
        </div>
      </CaptureShell>
    );
  }

  const sessionKey = `${account.user.id}:${account.session.id}:${sessionGeneration}`;
  const identityKey = `${account.user.id}:${account.session.id}`;
  const accountTimezone = account.preferences.timezone || "UTC";

  return (
    <CaptureShell subtitle={`Saving to ${account.user.email}`}>
      <UserQueryProvider
        key={identityKey}
        sessionKey={sessionKey}
        userId={account.user.id}
        isOwner={account.isOwner === true}
      >
        {/* Keyed strictly by `user.id:session.id` so ANY sign-out, account switch,
            or session rotation immediately unmounts and wipes URL, private notes,
            categories, tags, reminders, errors, and submission state. */}
        <AuthenticatedCaptureForm
          key={identityKey}
          userId={account.user.id}
          sessionId={account.session.id}
          accountTimezone={accountTimezone}
          initialUrl={captureAuth.boundSeedUrl}
          initialTitle={captureAuth.boundSeedTitle}
          handoffNotice={handoffNotice}
          accountSwitchedNotice={captureAuth.accountSwitched}
          onClearAccountSwitchedNotice={() =>
            setCaptureAuth((prev) =>
              prev.accountSwitched ? { ...prev, accountSwitched: false } : prev,
            )
          }
        />
      </UserQueryProvider>
    </CaptureShell>
  );
}

export default CapturePage;
