import { SESSION_CONTEXT_MISMATCH_CODE } from "@saved-resources/shared/constants";
import {
  NOTE_MAX_BYTES,
  NOTE_MAX_CODE_POINTS,
  countCodePoints,
  validateNoteText,
} from "@saved-resources/shared/organisation-validation";
import {
  utf8ByteLength,
  validateAndNormalizeResourceUrl,
} from "@saved-resources/shared/resource-url";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { captureExpectedAuthContext } from "../../api.js";
import { useAuth } from "../../auth-hooks.js";
import {
  mapApiErrorMessage,
  resourcesApi,
  type CreateResourceInput,
} from "../../lib/resources-api.js";
import { Link } from "../../router.js";
import { useRouter } from "../../router-hooks.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../reminders/reminder-form-utils.js";
import { Alert } from "../ui/Alert.js";
import { Button } from "../ui/Button.js";
import { buttonClassName } from "../ui/button-styles.js";
import { FormField, TextArea, TextInput } from "../ui/Field.js";
import {
  IconBookmark,
  IconClock,
  IconClose,
  IconEdit,
  IconExternalLink,
  IconPlus,
} from "../ui/Icons.js";
import { useToast } from "../ui/toast-hooks.js";
import { useQuickSaveBridge, hasActiveModalDialog } from "./quick-save-context.js";
import {
  beginActiveOperation,
  useTrackActiveOperation,
  useTrackUnsavedWork,
} from "../../lib/pwa-update-safety.js";

// Keep reminder scheduling UI lazily split until the user opens "Set a reminder".
const ReminderFormFields = lazy(() =>
  import("../reminders/ReminderFormFields.js").then((m) => ({
    default: m.ReminderFormFields,
  })),
);

function detectQueryParams(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).search.length > 1;
  } catch {
    return trimmed.includes("?");
  }
}

export interface QuickSavePanelProps {
  userId: string;
  accountTimezone: string;
  expanded: boolean;
  hidden?: boolean;
  overlayOpen?: boolean;
  onExpand: () => void;
  onCollapse: () => void;
}

/**
 * Non-modal, accessible, session-scoped floating Quick Save panel.
 * - Mounted strictly under a key containing `userId:sessionId:sessionGeneration` so any
 *   sign-out, account switch, or expiry wipes all in-memory draft state immediately.
 * - Zero `localStorage` / `sessionStorage` persistence for private URLs, notes, or reminders.
 * - Zero background polling, clipboard reads, or network requests upon opening.
 * - Uses `resourcesApi.create()` directly so URL, note, and optional reminder commit atomically.
 */
export function QuickSavePanel({
  userId,
  accountTimezone,
  expanded,
  hidden = false,
  overlayOpen = false,
  onExpand,
  onCollapse,
}: QuickSavePanelProps) {
  const { isCurrentSession, clearAccount, handleContextMismatch } = useAuth();
  const { location, navigate } = useRouter();
  const { notifyResourceCreated } = useQuickSaveBridge();
  const toast = useToast();

  const headingId = useId();
  const formId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const focusOnExpandRef = useRef(false);
  const focusLauncherOnCollapseRef = useRef(false);
  const shouldReturnFocusAfterSubmitRef = useRef(false);

  const [url, setUrl] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderDraft, setReminderDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);

  const hasReminderInput = Boolean(
    reminderDraft.localDate.trim() || reminderDraft.localTime.trim(),
  );
  const hasDraft = Boolean(url.trim() || note.trim() || hasReminderInput);
  useTrackUnsavedWork("floating-quick-save", hasDraft);
  useTrackActiveOperation("floating-quick-save-submit", submitting);
  const hasQueryParams = detectQueryParams(url);

  // Lift shared toasts cleanly above the floating Quick Save button or expanded panel.
  useEffect(() => {
    const root = document.documentElement;
    if (hidden) {
      root.style.removeProperty("--sd-toast-bottom");
      return;
    }
    const el = containerRef.current;
    const updateOffset = () => {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const offsetPx = Math.max(80, Math.ceil(rect.height + 32));
      root.style.setProperty("--sd-toast-bottom", `min(${offsetPx}px, calc(100dvh - 6rem))`);
    };
    updateOffset();
    if (typeof ResizeObserver !== "undefined" && el) {
      const ro = new ResizeObserver(updateOffset);
      ro.observe(el);
      return () => {
        ro.disconnect();
        root.style.removeProperty("--sd-toast-bottom");
      };
    }
    return () => {
      root.style.removeProperty("--sd-toast-bottom");
    };
  }, [
    hidden,
    expanded,
    noteOpen,
    reminderOpen,
    error,
    urlError,
    noteError,
    reminderError,
    duplicateId,
  ]);

  const clearDraftState = () => {
    setUrl("");
    setNote("");
    setNoteOpen(false);
    setReminderDraft(createEmptyReminderDraft(accountTimezone));
    setReminderOpen(false);
    setError(null);
    setUrlError(null);
    setNoteError(null);
    setReminderError(null);
    setDuplicateId(null);
  };

  // Deliberate keyboard focus transfers:
  // - Never steal focus on initial authenticated document-load auto-open.
  // - Focus URL input only when user explicitly activates the collapsed launcher.
  // - Return focus to launcher only when user minimised/escaped from inside panel
  //   or after a save whose originating focus remained inside the panel.
  useEffect(() => {
    if (hidden || overlayOpen || hasActiveModalDialog()) {
      focusOnExpandRef.current = false;
      focusLauncherOnCollapseRef.current = false;
      return;
    }
    if (expanded && focusOnExpandRef.current) {
      const timer = window.setTimeout(() => {
        focusOnExpandRef.current = false;
        if (!hasActiveModalDialog() && urlInputRef.current?.isConnected) {
          urlInputRef.current.focus();
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
    if (!expanded && focusLauncherOnCollapseRef.current) {
      const timer = window.setTimeout(() => {
        focusLauncherOnCollapseRef.current = false;
        if (!hasActiveModalDialog() && launcherRef.current?.isConnected) {
          launcherRef.current.focus();
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [expanded, hidden, overlayOpen]);

  // Track whether the user deliberately leaves the panel while inputs/button are
  // disabled during submission. Chromium blurs disabled buttons to document.body,
  // which must not be confused with intentional navigation away from Quick Save.
  useEffect(() => {
    if (!submitting) return;
    const clearIfOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !panelRef.current?.contains(target)) {
        shouldReturnFocusAfterSubmitRef.current = false;
      }
    };
    document.addEventListener("focusin", clearIfOutside, true);
    document.addEventListener("pointerdown", clearIfOutside, true);
    return () => {
      document.removeEventListener("focusin", clearIfOutside, true);
      document.removeEventListener("pointerdown", clearIfOutside, true);
    };
  }, [submitting]);

  const handleLauncherClick = () => {
    focusLauncherOnCollapseRef.current = false;
    focusOnExpandRef.current = true;
    onExpand();
  };

  const handleMinimise = () => {
    focusOnExpandRef.current = false;
    if (panelRef.current?.contains(document.activeElement)) {
      focusLauncherOnCollapseRef.current = true;
    }
    onCollapse();
  };

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !overlayOpen && !hasActiveModalDialog()) {
      event.stopPropagation();
      event.preventDefault();
      handleMinimise();
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current) return;

    setError(null);
    setUrlError(null);
    setNoteError(null);
    setReminderError(null);
    setDuplicateId(null);

    const urlCheck = validateAndNormalizeResourceUrl(url);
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

    const payload: CreateResourceInput = {
      url: urlCheck.originalUrl,
      ...(note.length > 0 ? { note } : {}),
      ...(reminderPayload ? { reminder: reminderPayload } : {}),
    };

    const authContext = captureExpectedAuthContext();
    const capturedGen = authContext?.generation ?? 0;

    shouldReturnFocusAfterSubmitRef.current = Boolean(
      panelRef.current?.contains(document.activeElement),
    );
    submittingRef.current = true;
    const releaseSubmit = beginActiveOperation("floating-quick-save-submit");
    setSubmitting(true);
    let res;
    try {
      res = await resourcesApi.create(payload, authContext);
    } finally {
      submittingRef.current = false;
      releaseSubmit();
    }

    if (res.contextMismatchHandled) {
      shouldReturnFocusAfterSubmitRef.current = false;
      navigate("/sign-in", { replace: true, bypassDirty: true });
      return;
    }
    if (!isCurrentSession(capturedGen, userId)) {
      shouldReturnFocusAfterSubmitRef.current = false;
      return;
    }
    setSubmitting(false);

    if (res.status === 409 && res.errorCode === SESSION_CONTEXT_MISMATCH_CODE) {
      shouldReturnFocusAfterSubmitRef.current = false;
      handleContextMismatch();
      navigate("/sign-in", { replace: true, bypassDirty: true });
      return;
    }
    if (res.status === 401) {
      shouldReturnFocusAfterSubmitRef.current = false;
      clearAccount();
      const returnPath = location.pathname === "/app" ? "/app" : location.pathname;
      navigate(`/sign-in?returnTo=${encodeURIComponent(returnPath)}`, {
        replace: true,
        bypassDirty: true,
      });
      return;
    }
    if (!res.ok || !res.data) {
      shouldReturnFocusAfterSubmitRef.current = false;
      if (res.errorCode === "RESOURCE_DUPLICATE") {
        setDuplicateId(res.existingResourceId ?? null);
        setError("You already saved this link.");
        return;
      }
      setError(mapApiErrorMessage(res, "Unable to save this link right now."));
      return;
    }

    const activeEl = document.activeElement;
    const focusMovedOutside =
      activeEl !== null &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      !panelRef.current?.contains(activeEl);
    const focusWasInsideOnSuccess = shouldReturnFocusAfterSubmitRef.current && !focusMovedOutside;
    shouldReturnFocusAfterSubmitRef.current = false;
    focusOnExpandRef.current = false;
    if (focusWasInsideOnSuccess && !overlayOpen && !hasActiveModalDialog()) {
      focusLauncherOnCollapseRef.current = true;
    }
    clearDraftState();
    onCollapse();
    void notifyResourceCreated(res.data, userId, capturedGen);
    toast.push("Link saved.", "success");
  };

  const handleOpenExisting = () => {
    onCollapse();
  };

  if (hidden) {
    return null;
  }

  if (!expanded) {
    return (
      <div
        ref={containerRef}
        data-testid="floating-quick-save-collapsed"
        inert={overlayOpen || undefined}
        aria-hidden={overlayOpen || undefined}
        className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30"
      >
        <button
          ref={launcherRef}
          type="button"
          onClick={handleLauncherClick}
          aria-expanded={false}
          aria-label={hasDraft ? "Open quick save (unsaved draft)" : "Open quick save"}
          className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border-2 border-ink bg-accent px-4 py-2 text-sm font-semibold whitespace-nowrap text-accent-ink shadow-[3px_3px_0_0_var(--color-ink)] transition-transform duration-150 hover:bg-accent-hover active:translate-x-[1px] active:translate-y-[1px] active:shadow-[1px_1px_0_0_var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
        >
          <IconBookmark className="h-4 w-4 shrink-0" />
          <span>Quick save</span>
          {hasDraft ? (
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full border border-ink bg-brand-yellow"
            />
          ) : null}
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="floating-quick-save-expanded"
      inert={overlayOpen || undefined}
      aria-hidden={overlayOpen || undefined}
      className="fixed right-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 z-30 sm:right-4 sm:bottom-4 sm:left-auto sm:w-[min(360px,calc(100vw-2rem))]"
    >
      <aside
        ref={panelRef}
        aria-labelledby={headingId}
        onKeyDown={handlePanelKeyDown}
        className="flex max-h-[min(78dvh,36rem)] flex-col overflow-hidden rounded-2xl border-2 border-ink bg-surface shadow-[4px_4px_0_0_var(--color-ink)] transition-opacity duration-150 sm:max-h-[min(82dvh,38rem)] motion-reduce:transition-none"
      >
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-border/70 px-4 pt-3.5 pb-2.5">
          <div className="min-w-0">
            <h2
              id={headingId}
              className="flex items-center gap-2 font-display text-base font-bold tracking-tight text-ink"
            >
              <span
                aria-hidden="true"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-ink bg-brand-yellow text-ink"
              >
                <IconBookmark className="h-3.5 w-3.5" />
              </span>
              <span>Quick save</span>
            </h2>
            <p className="mt-0.5 text-xs leading-snug text-ink-secondary">
              Save something to revisit later.
            </p>
          </div>
          <button
            type="button"
            onClick={handleMinimise}
            aria-label="Minimise quick save"
            className="inline-flex min-h-[36px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-lg border border-transparent text-ink-secondary hover:border-border-strong hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <IconClose className="h-4 w-4" />
          </button>
        </div>

        <form
          id={formId}
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
            {error ? (
              <Alert tone="error">
                <p className="text-xs leading-snug">{error}</p>
                {duplicateId ? (
                  <p className="mt-1.5">
                    <Link
                      to={`/app/resources/${encodeURIComponent(duplicateId)}`}
                      onClick={handleOpenExisting}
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
              id="floating-quick-save-url"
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
                  ref={urlInputRef}
                  name="url"
                  type="url"
                  inputMode="url"
                  placeholder="https://example.com/article"
                  autoComplete="url"
                  disabled={submitting}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (urlError) setUrlError(null);
                    if (error) setError(null);
                    if (duplicateId) setDuplicateId(null);
                  }}
                />
              )}
            </FormField>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setNoteOpen((prev) => !prev)}
                aria-expanded={noteOpen}
                aria-controls="floating-quick-save-note-panel"
                disabled={submitting}
                className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-border-control bg-bg px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-55"
              >
                <IconEdit className="h-3.5 w-3.5" />
                <span>{noteOpen ? "Hide note" : "Add a private note"}</span>
              </button>
              <button
                type="button"
                onClick={() => setReminderOpen((prev) => !prev)}
                aria-expanded={reminderOpen}
                aria-controls="floating-quick-save-reminder-panel"
                disabled={submitting}
                className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-border-control bg-bg px-2.5 py-1 text-xs font-semibold text-ink hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-55"
              >
                <IconClock className="h-3.5 w-3.5" />
                <span>{reminderOpen ? "Hide reminder" : "Set a reminder"}</span>
              </button>
            </div>

            {noteOpen ? (
              <div
                id="floating-quick-save-note-panel"
                className="rounded-xl border border-border bg-bg/70 p-2.5"
              >
                <FormField
                  id="floating-quick-save-note"
                  label="Private note"
                  {...(noteError ? { error: noteError } : {})}
                  hint={`${countCodePoints(note)} / ${NOTE_MAX_CODE_POINTS} characters. Kept private to your account.`}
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

            {reminderOpen ? (
              <div
                id="floating-quick-save-reminder-panel"
                className="rounded-xl border border-border bg-bg/70 p-2.5"
              >
                <Suspense
                  fallback={
                    <p className="text-xs text-ink-secondary" role="status">
                      Loading reminder controls...
                    </p>
                  }
                >
                  <ReminderFormFields
                    idPrefix="floating-qs-reminder"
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
          </div>

          <div
            data-testid="floating-quick-save-footer"
            className="shrink-0 border-t border-border bg-surface px-4 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                variant="primary"
                loading={submitting}
                className="min-h-[40px] flex-1"
              >
                {submitting ? "Saving..." : "Save link"}
              </Button>
              <Link
                to="/app/resources/new"
                onClick={onCollapse}
                className={buttonClassName({ variant: "secondary", size: "sm" })}
              >
                <IconPlus className="h-3.5 w-3.5" />
                <span>Full form</span>
              </Link>
            </div>

            {hasDraft ? (
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  onClick={clearDraftState}
                  disabled={submitting}
                  className="cursor-pointer rounded text-xs font-medium text-ink-muted underline underline-offset-2 hover:text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                >
                  Discard draft
                </button>
              </div>
            ) : null}
          </div>
        </form>
      </aside>
    </div>
  );
}

export default QuickSavePanel;
