import { formatUtcToLocalInputs, type ReminderView } from "@saved-resources/shared/reminders";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "../auth-hooks.js";
import { ReminderFormFields } from "../components/reminders/ReminderFormFields.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../components/reminders/reminder-form-utils.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { IconCheck, IconClock, IconExternalLink } from "../components/ui/Icons.js";
import { ConfirmDialog, Modal } from "../components/ui/Modal.js";
import { ResourceListSkeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import { describeQueryError } from "../lib/data-hooks.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../lib/query-utils.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../lib/pwa-update-safety.js";
import {
  remindersApi,
  type ReminderListItemDto,
  type ReminderSnoozeMode,
} from "../lib/reminders-api.js";
import { formatTimestamp, getHostnameLabel, isSafeExternalHttpUrl } from "../lib/resources-api.js";
import { Link } from "../router.js";

interface EditingReminderSnapshot {
  reminderId: string;
  resourceId: string;
  resourceTitle: string;
  version: number;
  sessionGeneration: number;
}

export function RemindersPage() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const accountTimezone = account?.preferences.timezone || "UTC";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const [view, setView] = useState<ReminderView>("upcoming");
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingReminderSnapshot | null>(null);
  const [editDraft, setEditDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<EditingReminderSnapshot | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.remindersList(userId, view),
    enabled: Boolean(userId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const capturedGen = sessionGeneration;
      const res = await remindersApi.list({
        view,
        limit: 25,
        cursor: pageParam,
        signal,
      });
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load reminders.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const invalidateAllReminderViews = async (resourceId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceDetail(userId, resourceId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
      invalidateDashboard(queryClient, userId),
    ]);
  };

  const snoozeMutation = useMutation({
    mutationFn: async (input: {
      item: ReminderListItemDto;
      mode: ReminderSnoozeMode;
      expectedTimezone?: string;
      capturedGen: number;
    }) => {
      setBusyId(input.item.id);
      return unwrapApiResult(
        await remindersApi.snooze(input.item.resourceId, {
          reminderId: input.item.id,
          expectedVersion: input.item.version,
          mode: input.mode,
          ...(input.mode === "tomorrow" && input.expectedTimezone
            ? { expectedTimezone: input.expectedTimezone }
            : {}),
        }),
        "Unable to snooze this reminder.",
      );
    },
    onMutate: () => setActionError(null),
    onSuccess: async (_data, vars) => {
      setBusyId(null);
      if (!isCurrentSession(vars.capturedGen)) return;
      await invalidateAllReminderViews(vars.item.resourceId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(
        vars.mode === "tomorrow"
          ? "Reminder snoozed until tomorrow morning."
          : vars.mode === "1h"
            ? "Reminder snoozed for 1 hour."
            : "Reminder snoozed for 15 minutes.",
        "success",
      );
    },
    onError: async (error, vars) => {
      setBusyId(null);
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError("This reminder changed elsewhere. The latest list has been reloaded.");
        await invalidateAllReminderViews(vars.item.resourceId);
        return;
      }
      setActionError(describeQueryError(error, "Unable to snooze this reminder."));
    },
  });

  const completeMutation = useMutation({
    mutationFn: async (input: { item: ReminderListItemDto; capturedGen: number }) => {
      setBusyId(input.item.id);
      return unwrapApiResult(
        await remindersApi.complete(input.item.resourceId, {
          reminderId: input.item.id,
          expectedVersion: input.item.version,
        }),
        "Unable to complete this reminder.",
      );
    },
    onMutate: () => setActionError(null),
    onSuccess: async (_data, vars) => {
      setBusyId(null);
      if (!isCurrentSession(vars.capturedGen)) return;
      await invalidateAllReminderViews(vars.item.resourceId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Reminder completed.", "success");
    },
    onError: async (error, vars) => {
      setBusyId(null);
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError("This reminder changed elsewhere. The latest list has been reloaded.");
        await invalidateAllReminderViews(vars.item.resourceId);
        return;
      }
      setActionError(describeQueryError(error, "Unable to complete this reminder."));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (input: { target: EditingReminderSnapshot }) =>
      unwrapApiResult(
        await remindersApi.cancel(input.target.resourceId, {
          reminderId: input.target.reminderId,
          expectedVersion: input.target.version,
        }),
        "Unable to cancel this reminder.",
      ),
    onMutate: () => setActionError(null),
    onSuccess: async (_data, vars) => {
      if (!isCurrentSession(vars.target.sessionGeneration)) return;
      setCancelTarget(null);
      await invalidateAllReminderViews(vars.target.resourceId);
      if (!isCurrentSession(vars.target.sessionGeneration)) return;
      toast.push("Reminder cancelled.", "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.target.sessionGeneration)) return;
      if (handleAuthExpiry(error, vars.target.sessionGeneration)) return;
      setCancelTarget(null);
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError("This reminder changed elsewhere. The latest list has been reloaded.");
        await invalidateAllReminderViews(vars.target.resourceId);
        return;
      }
      setActionError(describeQueryError(error, "Unable to cancel this reminder."));
    },
  });

  const rescheduleMutation = useMutation({
    mutationFn: async (input: {
      snapshot: EditingReminderSnapshot;
      payload: {
        localDate: string;
        localTime: string;
        expectedTimezone: string;
        disambiguation?: "earlier" | "later";
        expectedOffsetMinutes?: number;
      };
    }) =>
      unwrapApiResult(
        await remindersApi.reschedule(input.snapshot.resourceId, {
          reminderId: input.snapshot.reminderId,
          expectedVersion: input.snapshot.version,
          ...input.payload,
        }),
        "Unable to reschedule this reminder.",
      ),
    onMutate: () => {
      setEditError(null);
      setActionError(null);
    },
    onSuccess: async (_data, vars) => {
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      setEditing(null);
      await invalidateAllReminderViews(vars.snapshot.resourceId);
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      toast.push("Reminder rescheduled.", "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      if (handleAuthExpiry(error, vars.snapshot.sessionGeneration)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setEditError(describeQueryError(error, "This reminder changed elsewhere."));
        await invalidateAllReminderViews(vars.snapshot.resourceId);
        return;
      }
      setEditError(describeQueryError(error, "Unable to reschedule this reminder."));
    },
  });

  const items = listQuery.data?.pages.flatMap((page) => page.items) ?? [];
  useTrackUnsavedWork("reminders-edit-modal", editing !== null);
  useTrackActiveOperation(
    "reminders-mutation",
    busyId !== null || cancelMutation.isPending || rescheduleMutation.isPending,
  );
  const effectiveTimezone = listQuery.data?.pages[0]?.accountTimezone ?? accountTimezone;

  const openEditModal = (item: ReminderListItemDto) => {
    const title = item.resource.title?.trim() || getHostnameLabel(item.resource.normalisedUrl);
    const local = formatUtcToLocalInputs(item.dueAt, effectiveTimezone);
    setEditError(null);
    setEditDraft({
      localDate: local.localDate,
      localTime: local.localTime,
      disambiguation: null,
      expectedOffsetMinutes: null,
      expectedTimezone: effectiveTimezone,
    });
    setEditing({
      reminderId: item.id,
      resourceId: item.resourceId,
      resourceTitle: title,
      version: item.version,
      sessionGeneration,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Reminders
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            One-time revisit reminders shown in your account timezone ({effectiveTimezone}).
          </p>
        </div>
        <Link
          to="/app/resources/new"
          className={buttonClassName({ variant: "primary", size: "sm" })}
        >
          Save link with reminder
        </Link>
      </div>

      <div
        role="tablist"
        aria-label="Reminder views"
        className="flex items-center gap-2 border-b border-border pb-3"
      >
        {(["upcoming", "overdue"] as const).map((tab) => {
          const active = view === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setActionError(null);
                setView(tab);
              }}
              className={`rounded-full px-3.5 py-1.5 text-sm font-semibold transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                active
                  ? "border border-ink bg-accent text-accent-ink shadow-[2px_2px_0_0_var(--color-ink)]"
                  : "border border-border-control bg-surface text-ink-secondary hover:border-ink hover:bg-surface-subtle hover:text-ink"
              }`}
            >
              {tab === "upcoming" ? "Upcoming" : "Overdue"}
            </button>
          );
        })}
      </div>

      <p className="text-xs text-ink-muted">
        Reminders deliver in-app notifications when due. Optional reminder emails can be turned on
        in Account settings when email delivery is available.
      </p>

      {actionError ? (
        <Alert tone="error">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      {listQuery.isLoading ? (
        <ResourceListSkeleton />
      ) : listQuery.isError ? (
        <Alert tone="error" title="Could not load reminders">
          <p>{describeQueryError(listQuery.error, "Unable to load reminders.")}</p>
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={() => void listQuery.refetch()}>
              Retry
            </Button>
          </div>
        </Alert>
      ) : items.length === 0 ? (
        <EmptyState
          title={view === "upcoming" ? "No upcoming reminders" : "No overdue reminders"}
          description={
            view === "upcoming"
              ? "Schedule a one-time revisit reminder when saving a link or from any link's detail page."
              : "You are all caught up—none of your scheduled reminders are past due."
          }
          action={
            <Link to="/app" className={buttonClassName({ variant: "secondary" })}>
              Go to Library
            </Link>
          }
        />
      ) : (
        <div className="space-y-4">
          <ul
            className="space-y-3"
            aria-label={view === "upcoming" ? "Upcoming reminders" : "Overdue reminders"}
          >
            {items.map((item) => {
              const title =
                item.resource.title?.trim() || getHostnameLabel(item.resource.normalisedUrl);
              const isBusy = busyId === item.id;
              const safeUrl = isSafeExternalHttpUrl(item.resource.normalisedUrl);
              const tzDiffers = item.scheduledTimezone !== effectiveTimezone;
              return (
                <li
                  key={item.id}
                  className="space-y-3 rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={item.isOverdue ? "danger" : "accent"}
                          icon={<IconClock className="h-3 w-3" />}
                        >
                          {item.isOverdue ? "Overdue" : "Scheduled"}
                        </Badge>
                        {item.source === "ai_deadline" ? (
                          <Badge tone="ai">From confirmed deadline</Badge>
                        ) : null}
                        {item.resource.progressStatus === "reviewed" ? (
                          <Badge tone="neutral">Reviewed</Badge>
                        ) : item.resource.progressStatus === "completed" ? (
                          <Badge tone="success">Completed</Badge>
                        ) : null}
                      </div>

                      <h2 className="break-words text-base font-semibold text-ink">
                        <Link
                          to={`/app/resources/${item.resourceId}`}
                          className="hover:text-accent hover:underline"
                        >
                          {title}
                        </Link>
                      </h2>

                      <p className="text-sm text-ink-secondary">
                        Due{" "}
                        <strong className="font-medium text-ink">
                          {formatTimestamp(item.dueAt, effectiveTimezone)}
                        </strong>{" "}
                        ({effectiveTimezone})
                      </p>

                      {tzDiffers ? (
                        <p className="text-xs text-ink-muted">
                          Originally scheduled in {item.scheduledTimezone} (
                          {formatTimestamp(item.dueAt, item.scheduledTimezone)})
                        </p>
                      ) : null}

                      {item.source === "ai_deadline" && item.sourceDeadlineDateIso ? (
                        <p className="text-xs text-ink-muted">
                          Confirmed deadline date: {item.sourceDeadlineDateIso}
                          {item.sourceDeadlineLabel ? ` · ${item.sourceDeadlineLabel}` : ""}
                        </p>
                      ) : null}
                    </div>

                    {safeUrl ? (
                      <a
                        href={item.resource.normalisedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={buttonClassName({ variant: "ghost", size: "sm" })}
                      >
                        <IconExternalLink className="h-3.5 w-3.5" />
                        <span>Open link</span>
                      </a>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        snoozeMutation.mutate({ item, mode: "15m", capturedGen: sessionGeneration })
                      }
                    >
                      Snooze 15m
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        snoozeMutation.mutate({ item, mode: "1h", capturedGen: sessionGeneration })
                      }
                    >
                      Snooze 1h
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        snoozeMutation.mutate({
                          item,
                          mode: "tomorrow",
                          expectedTimezone: effectiveTimezone,
                          capturedGen: sessionGeneration,
                        })
                      }
                    >
                      Tomorrow 09:00
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => openEditModal(item)}
                    >
                      Reschedule
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      loading={isBusy && completeMutation.isPending}
                      onClick={() =>
                        completeMutation.mutate({ item, capturedGen: sessionGeneration })
                      }
                    >
                      <IconCheck className="h-3.5 w-3.5" />
                      <span>Complete</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        setCancelTarget({
                          reminderId: item.id,
                          resourceId: item.resourceId,
                          resourceTitle: title,
                          version: item.version,
                          sessionGeneration,
                        })
                      }
                    >
                      Cancel
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>

          {listQuery.hasNextPage ? (
            <div className="flex justify-center pt-2">
              <Button
                variant="secondary"
                loading={listQuery.isFetchingNextPage}
                onClick={() => void listQuery.fetchNextPage()}
              >
                Load more reminders
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <Modal
        open={editing !== null}
        onClose={() => {
          if (!rescheduleMutation.isPending) setEditing(null);
        }}
        title="Reschedule reminder"
        description={
          editing ? `Choose a new one-time revisit time for "${editing.resourceTitle}".` : ""
        }
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={rescheduleMutation.isPending}
              onClick={() => setEditing(null)}
            >
              Close
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={rescheduleMutation.isPending}
              onClick={() => {
                if (!editing || !isCurrentSession(editing.sessionGeneration)) {
                  setEditing(null);
                  return;
                }
                const check = validateReminderDraftForSubmit(editDraft, effectiveTimezone);
                if (!check.ok) {
                  setEditError(check.message);
                  return;
                }
                rescheduleMutation.mutate({
                  snapshot: editing,
                  payload: check.payload,
                });
              }}
            >
              Save schedule
            </Button>
          </div>
        }
      >
        <ReminderFormFields
          idPrefix="rem-page-edit"
          draft={editDraft}
          accountTimezone={effectiveTimezone}
          onChange={setEditDraft}
          disabled={rescheduleMutation.isPending}
          error={editError}
        />
      </Modal>

      <ConfirmDialog
        open={cancelTarget !== null}
        title="Cancel this reminder?"
        description={
          cancelTarget
            ? `The scheduled reminder for "${cancelTarget.resourceTitle}" will be cancelled. You can schedule a new one anytime from the link's detail page.`
            : ""
        }
        confirmLabel="Cancel reminder"
        cancelLabel="Keep reminder"
        destructive
        busy={cancelMutation.isPending}
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => {
          if (!cancelTarget || cancelMutation.isPending) return;
          cancelMutation.mutate({ target: cancelTarget });
        }}
      />
    </div>
  );
}
