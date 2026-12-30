import { formatUtcToLocalInputs } from "@saved-resources/shared/reminders";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import { describeQueryError } from "../../lib/data-hooks.js";
import { invalidateDashboard } from "../../lib/dashboard-invalidation.js";
import { queryKeys } from "../../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../../lib/pwa-update-safety.js";
import {
  remindersApi,
  type ReminderRecordDto,
  type ReminderSnoozeMode,
} from "../../lib/reminders-api.js";
import { formatTimestamp } from "../../lib/resources-api.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { IconCheck, IconClock } from "../ui/Icons.js";
import { ConfirmDialog, Modal } from "../ui/Modal.js";
import { useToast } from "../ui/toast-hooks.js";
import { ReminderFormFields } from "../reminders/ReminderFormFields.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../reminders/reminder-form-utils.js";

interface ReminderModalSnapshot {
  resourceId: string;
  reminderId: string | null;
  version: number | null;
  sessionGeneration: number;
}

interface CancelReminderSnapshot {
  resourceId: string;
  reminderId: string;
  version: number;
  sessionGeneration: number;
}

export function ResourceReminderCard({
  resourceId,
  resourceTitle,
  isArchived,
  activeReminder,
  accountTimezone,
}: {
  resourceId: string;
  resourceTitle: string;
  isArchived: boolean;
  activeReminder: ReminderRecordDto | null;
  accountTimezone: string;
}) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const [error, setError] = useState<string | null>(null);
  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [modalSnapshot, setModalSnapshot] = useState<ReminderModalSnapshot | null>(null);
  const [draft, setDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );
  const [modalError, setModalError] = useState<string | null>(null);
  const [cancelSnapshot, setCancelSnapshot] = useState<CancelReminderSnapshot | null>(null);

  const isCancelSnapshotValid =
    cancelSnapshot !== null &&
    activeReminder !== null &&
    cancelSnapshot.resourceId === resourceId &&
    cancelSnapshot.reminderId === activeReminder.id &&
    cancelSnapshot.version === activeReminder.version &&
    cancelSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(cancelSnapshot.sessionGeneration);

  const isCancelSnapshotStaleSameContext =
    cancelSnapshot !== null &&
    !isCancelSnapshotValid &&
    cancelSnapshot.resourceId === resourceId &&
    cancelSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(cancelSnapshot.sessionGeneration);

  const isEditSnapshotValid =
    modalMode === "create"
      ? modalSnapshot !== null &&
        modalSnapshot.resourceId === resourceId &&
        modalSnapshot.sessionGeneration === sessionGeneration &&
        isCurrentSession(modalSnapshot.sessionGeneration)
      : modalMode === "edit" &&
        modalSnapshot !== null &&
        activeReminder !== null &&
        modalSnapshot.resourceId === resourceId &&
        modalSnapshot.reminderId === activeReminder.id &&
        modalSnapshot.version === activeReminder.version &&
        modalSnapshot.sessionGeneration === sessionGeneration &&
        isCurrentSession(modalSnapshot.sessionGeneration);

  const visibleError =
    error ??
    (isCancelSnapshotStaleSameContext
      ? "This reminder changed while the confirmation dialog was open. Please review the updated reminder before cancelling."
      : null);

  const invalidate = async (targetResourceId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.resourceDetail(userId, targetResourceId),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
      invalidateDashboard(queryClient, userId),
    ]);
  };

  const saveMutation = useMutation({
    mutationFn: async (input: {
      mode: "create" | "edit";
      resourceId: string;
      reminderId: string | null;
      version: number | null;
      capturedGen: number;
      payload: {
        localDate: string;
        localTime: string;
        expectedTimezone: string;
        disambiguation?: "earlier" | "later";
        expectedOffsetMinutes?: number;
      };
    }) => {
      if (input.mode === "create") {
        return unwrapApiResult(
          await remindersApi.create(input.resourceId, input.payload),
          "Unable to schedule reminder.",
        );
      }
      return unwrapApiResult(
        await remindersApi.reschedule(input.resourceId, {
          reminderId: input.reminderId!,
          expectedVersion: input.version!,
          ...input.payload,
        }),
        "Unable to reschedule reminder.",
      );
    },
    onMutate: () => {
      setModalError(null);
      setError(null);
    },
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setModalMode(null);
      setModalSnapshot(null);
      await invalidate(vars.resourceId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(
        vars.mode === "create" ? "Reminder scheduled." : "Reminder rescheduled.",
        "success",
      );
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        setModalError(describeQueryError(err, "This reminder changed elsewhere."));
        await invalidate(vars.resourceId);
        return;
      }
      setModalError(describeQueryError(err, "Unable to save reminder."));
    },
  });

  const snoozeMutation = useMutation({
    mutationFn: async (input: {
      resourceId: string;
      reminderId: string;
      version: number;
      mode: ReminderSnoozeMode;
      expectedTimezone?: string;
      capturedGen: number;
    }) =>
      unwrapApiResult(
        await remindersApi.snooze(input.resourceId, {
          reminderId: input.reminderId,
          expectedVersion: input.version,
          mode: input.mode,
          ...(input.mode === "tomorrow" && input.expectedTimezone
            ? { expectedTimezone: input.expectedTimezone }
            : {}),
        }),
        "Unable to snooze reminder.",
      ),
    onMutate: () => setError(null),
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      await invalidate(vars.resourceId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Reminder snoozed.", "success");
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setError(describeQueryError(err, "Unable to snooze reminder."));
      await invalidate(vars.resourceId);
    },
  });

  const terminalMutation = useMutation({
    mutationFn: async (input: {
      action: "complete" | "cancel";
      resourceId: string;
      reminderId: string;
      version: number;
      capturedGen: number;
    }) =>
      unwrapApiResult(
        input.action === "complete"
          ? await remindersApi.complete(input.resourceId, {
              reminderId: input.reminderId,
              expectedVersion: input.version,
            })
          : await remindersApi.cancel(input.resourceId, {
              reminderId: input.reminderId,
              expectedVersion: input.version,
            }),
        `Unable to ${input.action} reminder.`,
      ),
    onMutate: () => setError(null),
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setCancelSnapshot(null);
      await invalidate(vars.resourceId);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push(
        vars.action === "complete" ? "Reminder completed." : "Reminder cancelled.",
        "success",
      );
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setCancelSnapshot(null);
      setError(describeQueryError(err, `Unable to ${vars.action} reminder.`));
      await invalidate(vars.resourceId);
    },
  });

  const openCreate = () => {
    setModalError(null);
    setDraft(createEmptyReminderDraft(accountTimezone));
    setModalSnapshot({ resourceId, reminderId: null, version: null, sessionGeneration });
    setModalMode("create");
  };

  const openEdit = () => {
    if (!activeReminder) return;
    const local = formatUtcToLocalInputs(activeReminder.dueAt, accountTimezone);
    setModalError(null);
    setDraft({
      localDate: local.localDate,
      localTime: local.localTime,
      disambiguation: null,
      expectedOffsetMinutes: null,
      expectedTimezone: accountTimezone,
    });
    setModalSnapshot({
      resourceId,
      reminderId: activeReminder.id,
      version: activeReminder.version,
      sessionGeneration,
    });
    setModalMode("edit");
  };

  const openCancelConfirm = () => {
    if (!activeReminder) return;
    setError(null);
    setCancelSnapshot({
      resourceId,
      reminderId: activeReminder.id,
      version: activeReminder.version,
      sessionGeneration,
    });
  };

  const busy = saveMutation.isPending || snoozeMutation.isPending || terminalMutation.isPending;
  useTrackUnsavedWork(`resource-reminder-${resourceId}`, modalMode !== null);
  useTrackActiveOperation(`resource-reminder-busy-${resourceId}`, busy);
  const tzDiffers = activeReminder !== null && activeReminder.scheduledTimezone !== accountTimezone;

  return (
    <section
      aria-labelledby="resource-reminder-heading"
      className="space-y-3 rounded-xl border border-ink/20 bg-surface-subtle/50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id="resource-reminder-heading"
            className="text-xs font-semibold tracking-wider text-ink-muted uppercase"
          >
            Revisit reminder
          </h2>
          {activeReminder ? (
            <Badge
              tone={activeReminder.isOverdue ? "danger" : "accent"}
              icon={<IconClock className="h-3 w-3" />}
            >
              {activeReminder.isOverdue ? "Overdue" : "Scheduled"}
            </Badge>
          ) : (
            <Badge tone="neutral">None scheduled</Badge>
          )}
          {activeReminder?.source === "ai_deadline" ? (
            <Badge tone="ai">From confirmed deadline</Badge>
          ) : null}
        </div>

        {!activeReminder && !isArchived ? (
          <Button variant="secondary" size="sm" onClick={openCreate}>
            <IconClock className="h-3.5 w-3.5" />
            <span>Schedule reminder</span>
          </Button>
        ) : null}
      </div>

      {visibleError ? (
        <Alert tone="error">
          <p>{visibleError}</p>
        </Alert>
      ) : null}

      {activeReminder ? (
        <div className="space-y-3">
          <div className="space-y-1 text-sm">
            <p className="text-ink-secondary">
              Due{" "}
              <strong className="font-medium text-ink">
                {formatTimestamp(activeReminder.dueAt, accountTimezone)}
              </strong>{" "}
              ({accountTimezone})
            </p>
            {tzDiffers ? (
              <p className="text-xs text-ink-muted">
                Originally scheduled in {activeReminder.scheduledTimezone} (
                {formatTimestamp(activeReminder.dueAt, activeReminder.scheduledTimezone)})
              </p>
            ) : null}
            {activeReminder.source === "ai_deadline" && activeReminder.sourceDeadlineDateIso ? (
              <p className="text-xs text-ink-muted">
                Confirmed deadline: {activeReminder.sourceDeadlineDateIso}
                {activeReminder.sourceDeadlineLabel
                  ? ` · ${activeReminder.sourceDeadlineLabel}`
                  : ""}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                snoozeMutation.mutate({
                  resourceId,
                  reminderId: activeReminder.id,
                  version: activeReminder.version,
                  mode: "15m",
                  capturedGen: sessionGeneration,
                })
              }
            >
              Snooze 15m
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                snoozeMutation.mutate({
                  resourceId,
                  reminderId: activeReminder.id,
                  version: activeReminder.version,
                  mode: "1h",
                  capturedGen: sessionGeneration,
                })
              }
            >
              Snooze 1h
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                snoozeMutation.mutate({
                  resourceId,
                  reminderId: activeReminder.id,
                  version: activeReminder.version,
                  mode: "tomorrow",
                  expectedTimezone: accountTimezone,
                  capturedGen: sessionGeneration,
                })
              }
            >
              Tomorrow 09:00
            </Button>
            <Button variant="secondary" size="sm" disabled={busy} onClick={openEdit}>
              Reschedule
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                terminalMutation.mutate({
                  action: "complete",
                  resourceId,
                  reminderId: activeReminder.id,
                  version: activeReminder.version,
                  capturedGen: sessionGeneration,
                })
              }
            >
              <IconCheck className="h-3.5 w-3.5" />
              <span>Complete</span>
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={openCancelConfirm}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-ink-muted">
          {isArchived
            ? "Archived links cannot have active reminders. Restore this link first to schedule one."
            : "No revisit reminder is active for this link. Schedule one to keep track of when to return."}
        </p>
      )}

      <Modal
        open={modalMode !== null && isEditSnapshotValid}
        onClose={() => {
          if (!saveMutation.isPending) {
            setModalMode(null);
            setModalSnapshot(null);
          }
        }}
        title={modalMode === "edit" ? "Reschedule reminder" : "Schedule revisit reminder"}
        description={`Choose a one-time revisit time for "${resourceTitle}".`}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={saveMutation.isPending}
              onClick={() => {
                setModalMode(null);
                setModalSnapshot(null);
              }}
            >
              Close
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saveMutation.isPending}
              onClick={() => {
                if (!modalMode || !modalSnapshot || !isEditSnapshotValid) {
                  setModalMode(null);
                  setModalSnapshot(null);
                  setError(
                    "This reminder changed while the editor was open. Please review and try again.",
                  );
                  return;
                }
                const check = validateReminderDraftForSubmit(draft, accountTimezone);
                if (!check.ok) {
                  setModalError(check.message);
                  return;
                }
                saveMutation.mutate({
                  mode: modalMode,
                  resourceId: modalSnapshot.resourceId,
                  reminderId: modalSnapshot.reminderId,
                  version: modalSnapshot.version,
                  capturedGen: modalSnapshot.sessionGeneration,
                  payload: check.payload,
                });
              }}
            >
              {modalMode === "edit" ? "Save schedule" : "Save reminder"}
            </Button>
          </div>
        }
      >
        <ReminderFormFields
          idPrefix="detail-rem"
          draft={draft}
          accountTimezone={accountTimezone}
          onChange={setDraft}
          disabled={saveMutation.isPending}
          error={modalError}
        />
      </Modal>

      <ConfirmDialog
        open={isCancelSnapshotValid}
        title="Cancel this reminder?"
        description="The scheduled reminder will be cancelled. You can schedule a new one anytime."
        confirmLabel="Cancel reminder"
        cancelLabel="Keep reminder"
        destructive
        busy={terminalMutation.isPending}
        onCancel={() => setCancelSnapshot(null)}
        onConfirm={() => {
          if (terminalMutation.isPending) return;
          if (!cancelSnapshot || !isCancelSnapshotValid) {
            setCancelSnapshot(null);
            setError(
              "This reminder changed while the confirmation dialog was open. Please review the updated reminder before cancelling.",
            );
            return;
          }
          terminalMutation.mutate({
            action: "cancel",
            resourceId: cancelSnapshot.resourceId,
            reminderId: cancelSnapshot.reminderId,
            version: cancelSnapshot.version,
            capturedGen: cancelSnapshot.sessionGeneration,
          });
        }}
      />
    </section>
  );
}
