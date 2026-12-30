import { getEligibleAiDeadlineDate } from "@saved-resources/shared/reminders";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import {
  enrichmentApi,
  type EnrichmentDetail,
  type ReviewSuggestionPayload,
} from "../../lib/enrichment-api.js";
import { describeQueryError } from "../../lib/data-hooks.js";
import { invalidateDashboard } from "../../lib/dashboard-invalidation.js";
import { invalidateRelatedResources } from "../../lib/related-invalidation.js";
import { queryKeys } from "../../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { remindersApi } from "../../lib/reminders-api.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../../lib/pwa-update-safety.js";
import { formatTimestamp } from "../../lib/resources-api.js";
import { Link } from "../../router.js";
import { ReminderFormFields } from "../reminders/ReminderFormFields.js";
import {
  createEmptyReminderDraft,
  validateReminderDraftForSubmit,
  type ReminderDraftState,
} from "../reminders/reminder-form-utils.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { FormField, TextInput } from "../ui/Field.js";
import { ConfirmDialog, Modal } from "../ui/Modal.js";
import { useToast } from "../ui/toast-hooks.js";

interface PendingDeadlineReminderSnapshot {
  resourceId: string;
  enrichmentId: string;
  extractionGeneration: number;
  deadlineIndex: number;
  reviewStatus: "accepted" | "corrected";
  confirmedDateIso: string | null;
  label: string;
  rawText: string;
  timeText: string | null;
  timezoneMentioned: string | null;
  sessionGeneration: number;
}

interface PendingDeadlineEditSnapshot {
  resourceId: string;
  enrichmentId: string;
  extractionGeneration: number | null;
  suggestionIndex: number;
  sessionGeneration: number;
  label: string;
}

interface PendingConfirmSnapshot {
  resourceId: string;
  enrichmentId: string;
  version: number;
  sessionGeneration: number;
  title: string;
  description: string;
  confirmLabel: string;
  payload: ReviewSuggestionPayload;
}

const PURPOSE_LABELS: Record<string, string> = {
  article: "Article",
  job_posting: "Job posting",
  course: "Course",
  tool: "Tool",
  documentation: "Documentation",
  research: "Research paper",
  event: "Event",
  product: "Product",
  reference: "Reference",
  other: "Other",
};

/**
 * Visually distinct AI-generated suggestions panel rendered inside ResourceDetailPage.
 *
 * Security invariants:
 * - Zero HTML injection: every AI string renders strictly as React plain text.
 * - Clearly labelled as unverified AI output (plus synthetic badge when `isSynthetic`).
 * - Acceptance of title, description, category, or tag uses a snapshot-bound ConfirmDialog
 *   (`{ resourceId, enrichmentId, version, sessionGeneration }`) that invalidates immediately
 *   if the resource, enrichment generation, version, or session changes while open.
 * - Zero automatic reminders created when confirming/correcting deadline candidates.
 */
export function EnrichmentPanel({
  resourceId,
  resourceVersion,
  extractionGeneration,
  userTimezone,
  isArchived = false,
  hasActiveReminder = false,
}: {
  resourceId: string;
  resourceVersion: number;
  extractionGeneration: number | null;
  userTimezone?: string | undefined;
  isArchived?: boolean;
  hasActiveReminder?: boolean;
}) {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const accountTimezone = userTimezone || account?.preferences.timezone || "UTC";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const [panelError, setPanelError] = useState<string | null>(null);
  const [confirmSnapshot, setConfirmSnapshot] = useState<PendingConfirmSnapshot | null>(null);
  const [editingDeadline, setEditingDeadline] = useState<PendingDeadlineEditSnapshot | null>(null);
  const [correctedDate, setCorrectedDate] = useState("");
  const [clearDeadlineDate, setClearDeadlineDate] = useState(false);
  const [correctedNote, setCorrectedNote] = useState("");
  const [deadlineReminderSnap, setDeadlineReminderSnap] =
    useState<PendingDeadlineReminderSnapshot | null>(null);
  const [deadlineReminderDraft, setDeadlineReminderDraft] = useState<ReminderDraftState>(() =>
    createEmptyReminderDraft(accountTimezone),
  );
  const [deadlineReminderError, setDeadlineReminderError] = useState<string | null>(null);
  const [pollState, setPollState] = useState<{ key: string; count: number; timedOut: boolean }>({
    key: "",
    count: 0,
    timedOut: false,
  });

  const pollKey = `${sessionGeneration}:${resourceId}`;
  const pollCount = pollState.key === pollKey ? pollState.count : 0;
  const pollTimedOut = pollState.key === pollKey ? pollState.timedOut : false;

  const enrichmentQuery = useQuery({
    queryKey: ["resource-enrichment", userId, resourceId],
    enabled: Boolean(userId && resourceId),
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const res = await enrichmentApi.getEnrichment(resourceId, signal);
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load AI suggestions.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
  });

  const data = enrichmentQuery.data;
  const isActive = data?.status === "queued" || data?.status === "processing";
  const { refetch, isError } = enrichmentQuery;

  // Bounded polling ONLY while enrichment job is queued/processing.
  useEffect(() => {
    if (!isActive || pollTimedOut || isError) return;
    const capturedGen = sessionGeneration;
    const capturedKey = pollKey;
    const timer = setTimeout(() => {
      if (!isCurrentSession(capturedGen)) return;
      setPollState((prev) => {
        const nextCount = (prev.key === capturedKey ? prev.count : 0) + 1;
        return { key: capturedKey, count: nextCount, timedOut: nextCount >= 20 };
      });
      void refetch();
    }, 3000);
    return () => clearTimeout(timer);
  }, [
    isActive,
    pollTimedOut,
    pollCount,
    pollKey,
    isError,
    refetch,
    sessionGeneration,
    isCurrentSession,
  ]);

  const isSnapshotValid =
    confirmSnapshot !== null &&
    data !== undefined &&
    data.enrichmentId !== null &&
    confirmSnapshot.resourceId === resourceId &&
    confirmSnapshot.enrichmentId === data.enrichmentId &&
    confirmSnapshot.version === resourceVersion &&
    confirmSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(confirmSnapshot.sessionGeneration);

  const isSnapshotStaleSameContext =
    confirmSnapshot !== null &&
    !isSnapshotValid &&
    confirmSnapshot.resourceId === resourceId &&
    confirmSnapshot.sessionGeneration === sessionGeneration &&
    isCurrentSession(confirmSnapshot.sessionGeneration);

  const scheduleFromDeadlineMutation = useMutation({
    mutationFn: async (input: {
      snapshot: PendingDeadlineReminderSnapshot;
      payload: {
        localDate: string;
        localTime: string;
        expectedTimezone: string;
        disambiguation?: "earlier" | "later";
        expectedOffsetMinutes?: number;
      };
    }) =>
      unwrapApiResult(
        await remindersApi.create(input.snapshot.resourceId, {
          ...input.payload,
          aiProvenance: {
            enrichmentId: input.snapshot.enrichmentId,
            extractionGeneration: input.snapshot.extractionGeneration,
            deadlineIndex: input.snapshot.deadlineIndex,
            expectedDecision: input.snapshot.reviewStatus,
            expectedDateIso: input.snapshot.confirmedDateIso,
          },
        }),
        "Unable to schedule reminder from confirmed deadline.",
      ),
    onMutate: () => {
      setDeadlineReminderError(null);
      setPanelError(null);
    },
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      setDeadlineReminderSnap(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceDetail(userId, resourceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      toast.push("Reminder scheduled from confirmed deadline.", "success");
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.snapshot.sessionGeneration)) return;
      if (handleAuthExpiry(err, vars.snapshot.sessionGeneration)) return;
      if (err instanceof ApiRequestError && (err.status === 409 || err.status === 422)) {
        setDeadlineReminderError(
          describeQueryError(err, "Deadline changed or cannot be scheduled."),
        );
        await enrichmentQuery.refetch();
        return;
      }
      setDeadlineReminderError(
        describeQueryError(err, "Unable to schedule reminder from confirmed deadline."),
      );
    },
  });

  const isDeadlineReminderSnapValid =
    deadlineReminderSnap !== null &&
    data !== undefined &&
    deadlineReminderSnap.resourceId === resourceId &&
    deadlineReminderSnap.enrichmentId === data.enrichmentId &&
    deadlineReminderSnap.extractionGeneration === data.extractionGeneration &&
    deadlineReminderSnap.sessionGeneration === sessionGeneration &&
    isCurrentSession(deadlineReminderSnap.sessionGeneration) &&
    (() => {
      const cand = data.deadlineCandidates[deadlineReminderSnap.deadlineIndex];
      if (!cand) return false;
      const elig = getEligibleAiDeadlineDate(cand);
      return (
        elig.eligible &&
        cand.reviewStatus === deadlineReminderSnap.reviewStatus &&
        elig.confirmedDateIso === deadlineReminderSnap.confirmedDateIso
      );
    })();

  const isDeadlineReminderSnapStale = deadlineReminderSnap !== null && !isDeadlineReminderSnapValid;

  const isDeadlineEditValid =
    editingDeadline !== null &&
    data !== undefined &&
    data.enrichmentId !== null &&
    editingDeadline.resourceId === resourceId &&
    editingDeadline.enrichmentId === data.enrichmentId &&
    editingDeadline.extractionGeneration === data.extractionGeneration &&
    editingDeadline.sessionGeneration === sessionGeneration &&
    isCurrentSession(editingDeadline.sessionGeneration) &&
    data.deadlineCandidates[editingDeadline.suggestionIndex] !== undefined;

  const isDeadlineEditStaleSameContext =
    editingDeadline !== null &&
    !isDeadlineEditValid &&
    editingDeadline.resourceId === resourceId &&
    editingDeadline.sessionGeneration === sessionGeneration &&
    isCurrentSession(editingDeadline.sessionGeneration);

  const visibleError =
    panelError ??
    (isSnapshotStaleSameContext
      ? "This link or its AI suggestions changed while the confirmation dialog was open. Please review and confirm again."
      : isDeadlineEditStaleSameContext
        ? "These AI suggestions changed while you were correcting a deadline. Please reopen the correction form."
        : null);

  const requestMutation = useMutation({
    mutationFn: async (input: {
      expectedExtractionGeneration?: number;
      expectedVersion: number;
      capturedGen: number;
    }) =>
      unwrapApiResult(
        await enrichmentApi.requestEnrichment(resourceId, {
          expectedVersion: input.expectedVersion,
          ...(input.expectedExtractionGeneration !== undefined
            ? { expectedExtractionGeneration: input.expectedExtractionGeneration }
            : {}),
        }),
        "Unable to request AI enrichment.",
      ),
    onMutate: () => setPanelError(null),
    onSuccess: (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setPollState({ key: pollKey, count: 0, timedOut: false });
      queryClient.setQueryData(["resource-enrichment", userId, resourceId], updated);
      void invalidateDashboard(queryClient, userId);
      toast.push("AI enrichment queued.", "success");
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setPanelError(describeQueryError(err, "Unable to request AI enrichment."));
      if (err instanceof ApiRequestError && err.status === 409) {
        await refetch();
      }
    },
  });

  const reviewMutation = useMutation({
    mutationFn: async (input: {
      resourceId: string;
      payload: ReviewSuggestionPayload;
      capturedGen: number;
    }) =>
      unwrapApiResult(
        await enrichmentApi.reviewSuggestion(input.resourceId, input.payload),
        "Unable to save suggestion review.",
      ),
    onMutate: () => {
      setPanelError(null);
      setConfirmSnapshot(null);
    },
    onSuccess: async (updated: EnrichmentDetail, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      queryClient.setQueryData(["resource-enrichment", userId, vars.resourceId], updated);
      setEditingDeadline(null);
      setClearDeadlineDate(false);
      if (updated.appliedVersion !== undefined) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.resourceDetail(userId, vars.resourceId),
        });
        await queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) });
        await queryClient.invalidateQueries({ queryKey: ["categories", userId] });
        await queryClient.invalidateQueries({ queryKey: ["tags", userId] });
        void invalidateRelatedResources(queryClient, userId);
        await invalidateDashboard(queryClient, userId);
        toast.push("Suggestion applied to your link.", "success");
      }
    },
    onError: async (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        setPanelError(
          "This link or its AI suggestions changed in another tab. Reloaded the latest state below.",
        );
        await refetch();
        await queryClient.invalidateQueries({
          queryKey: queryKeys.resourceDetail(userId, vars.resourceId),
        });
        return;
      }
      setPanelError(describeQueryError(err, "Unable to save suggestion review."));
    },
  });

  useTrackUnsavedWork(
    `enrichment-dialog-${resourceId}`,
    confirmSnapshot !== null || editingDeadline !== null || deadlineReminderSnap !== null,
  );
  useTrackActiveOperation(
    `enrichment-mutations-${resourceId}`,
    requestMutation.isPending || reviewMutation.isPending || scheduleFromDeadlineMutation.isPending,
  );

  const openConfirm = (
    title: string,
    description: string,
    confirmLabel: string,
    payload: ReviewSuggestionPayload,
  ) => {
    if (!data?.enrichmentId) return;
    setPanelError(null);
    setConfirmSnapshot({
      resourceId,
      enrichmentId: data.enrichmentId,
      version: resourceVersion,
      sessionGeneration,
      title,
      description,
      confirmLabel,
      payload,
    });
  };

  if (enrichmentQuery.isLoading) {
    return (
      <section
        aria-label="AI suggestions"
        className="rounded-2xl border-2 border-ai-border bg-ai-subtle/60 p-4 sm:p-5"
      >
        <p className="text-sm text-ink-muted">Loading AI suggestions…</p>
      </section>
    );
  }

  if (!data) return null;

  return (
    <section
      aria-labelledby="ai-enrichment-heading"
      className="space-y-3 rounded-2xl border-2 border-ai-border bg-ai-subtle/60 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="ai-enrichment-heading" className="text-sm font-semibold text-ink">
            AI suggestions
          </h2>
          <span role="status" aria-live="polite">
            {data.status === "disabled" ? (
              <Badge tone="neutral">AI disabled</Badge>
            ) : data.status === "not_requested" ? (
              <Badge tone="neutral">Not enriched</Badge>
            ) : data.status === "queued" ? (
              <Badge tone="neutral">Queued</Badge>
            ) : data.status === "processing" ? (
              <Badge tone="ai">Enriching</Badge>
            ) : data.status === "completed" ? (
              <Badge tone="ai">AI-generated</Badge>
            ) : data.status === "quota_limited" ? (
              <Badge tone="warning">Quota limited</Badge>
            ) : (
              <Badge tone="danger">Failed</Badge>
            )}
          </span>
          {data.isSynthetic ? <Badge tone="warning">Synthetic test output</Badge> : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isActive && pollTimedOut ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setPollState({ key: pollKey, count: 0, timedOut: false });
                void refetch();
              }}
            >
              Check status
            </Button>
          ) : null}
          {data.canRequestEnrichment ? (
            <Button
              variant="secondary"
              size="sm"
              loading={requestMutation.isPending}
              onClick={() => {
                requestMutation.mutate({
                  expectedVersion: resourceVersion,
                  ...(data.extractionGeneration !== null
                    ? { expectedExtractionGeneration: data.extractionGeneration }
                    : extractionGeneration !== null
                      ? { expectedExtractionGeneration: extractionGeneration }
                      : {}),
                  capturedGen: sessionGeneration,
                });
              }}
            >
              {data.status === "completed" ||
              data.status === "failed" ||
              data.status === "quota_limited"
                ? "Retry AI enrichment"
                : "Generate AI suggestions"}
            </Button>
          ) : null}
        </div>
      </div>

      {visibleError ? (
        <Alert tone="error">
          <p>{visibleError}</p>
        </Alert>
      ) : null}

      {data.errorMessage && !isActive ? (
        <p className="text-sm text-ink-secondary">
          {data.errorMessage}{" "}
          {data.errorCode === "AI_CONSENT_REQUIRED" ? (
            <Link to="/settings" className="font-medium text-accent underline underline-offset-2">
              Open Account settings
            </Link>
          ) : null}
        </p>
      ) : null}

      {isActive ? (
        <p className="text-sm text-ink-secondary">
          {pollTimedOut
            ? "Still generating AI suggestions. You can check again shortly or continue editing manually."
            : "Generating unverified AI suggestions from extracted public webpage text."}
        </p>
      ) : null}

      {data.status === "completed" && data.enrichmentId ? (
        <div className="space-y-4 border-t border-ai-border/60 pt-3">
          <p className="text-xs text-ink-muted">
            Unverified AI-generated suggestions ({data.provider ?? "unknown"} /{" "}
            {data.model ?? "unknown"}, prompt {data.promptVersion ?? "v1"}). Review carefully before
            applying to your link.
          </p>

          {data.purpose ? (
            <div>
              <p className="text-xs font-medium text-ink-muted">Likely purpose</p>
              <p className="mt-0.5 text-sm text-ink">
                {PURPOSE_LABELS[data.purpose] ?? data.purpose}
                {data.purposeDetail ? ` — ${data.purposeDetail}` : ""}
              </p>
            </div>
          ) : null}

          {data.suggestedTitle ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-ink-muted">Suggested title</p>
              <p className="break-words text-sm text-ink">{data.suggestedTitle}</p>
              <div className="flex flex-wrap gap-2">
                {data.titleReviewStatus === "accepted" ? (
                  <Badge tone="success">Applied</Badge>
                ) : data.titleReviewStatus === "rejected" ? (
                  <Badge tone="neutral">Dismissed</Badge>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        openConfirm(
                          "Apply suggested title?",
                          `Replace your current title with "${data.suggestedTitle}"?`,
                          "Apply title",
                          {
                            action: "apply_title",
                            expectedEnrichmentId: data.enrichmentId!,
                            expectedVersion: resourceVersion,
                          },
                        )
                      }
                    >
                      Apply title
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        reviewMutation.mutate({
                          resourceId,
                          capturedGen: sessionGeneration,
                          payload: {
                            action: "reject_suggestion",
                            target: "title",
                            expectedEnrichmentId: data.enrichmentId!,
                          },
                        })
                      }
                    >
                      Dismiss
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {data.summary ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-ink-muted">AI summary</p>
              <p className="whitespace-pre-wrap break-words text-sm text-ink-secondary">
                {data.summary}
              </p>
              <div className="flex flex-wrap gap-2">
                {data.descriptionReviewStatus === "accepted" ? (
                  <Badge tone="success">Applied as description</Badge>
                ) : data.descriptionReviewStatus === "rejected" ? (
                  <Badge tone="neutral">Dismissed</Badge>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        openConfirm(
                          "Apply AI summary as description?",
                          "Replace your link description with this AI-generated summary?",
                          "Apply description",
                          {
                            action: "apply_description",
                            expectedEnrichmentId: data.enrichmentId!,
                            expectedVersion: resourceVersion,
                          },
                        )
                      }
                    >
                      Apply as description
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        reviewMutation.mutate({
                          resourceId,
                          capturedGen: sessionGeneration,
                          payload: {
                            action: "reject_suggestion",
                            target: "description",
                            expectedEnrichmentId: data.enrichmentId!,
                          },
                        })
                      }
                    >
                      Dismiss
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : null}

          {data.categorySuggestions.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-muted">Suggested categories</p>
              <ul className="space-y-1.5">
                {data.categorySuggestions.map((cat, idx) => (
                  <li key={`${cat.name}-${idx}`} className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-ink">{cat.name}</span>
                    {cat.matchedCategoryName ? (
                      <Badge tone="accent">Matches: {cat.matchedCategoryName}</Badge>
                    ) : (
                      <Badge tone="neutral">New</Badge>
                    )}
                    {cat.reviewStatus === "accepted" ? (
                      <Badge tone="success">Applied</Badge>
                    ) : cat.reviewStatus === "rejected" ? (
                      <Badge tone="neutral">Dismissed</Badge>
                    ) : (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            openConfirm(
                              cat.matchedCategoryId
                                ? "Assign existing category?"
                                : "Create and assign category?",
                              cat.matchedCategoryId
                                ? `Assign "${cat.matchedCategoryName}" to this link?`
                                : `Create a new category "${cat.name}" and assign it to this link?`,
                              cat.matchedCategoryId ? "Assign category" : "Create & assign",
                              {
                                action: "accept_category",
                                suggestionIndex: idx,
                                expectedEnrichmentId: data.enrichmentId!,
                                expectedVersion: resourceVersion,
                                ...(cat.matchedCategoryId
                                  ? { existingCategoryId: cat.matchedCategoryId }
                                  : { createIfMissing: true }),
                              },
                            )
                          }
                        >
                          {cat.matchedCategoryId ? "Assign" : "Create & assign"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            reviewMutation.mutate({
                              resourceId,
                              capturedGen: sessionGeneration,
                              payload: {
                                action: "reject_suggestion",
                                target: "category",
                                suggestionIndex: idx,
                                expectedEnrichmentId: data.enrichmentId!,
                              },
                            })
                          }
                        >
                          Dismiss
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.tagSuggestions.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-ink-muted">Suggested tags</p>
              <ul className="space-y-1.5">
                {data.tagSuggestions.map((tag, idx) => (
                  <li key={`${tag.name}-${idx}`} className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-ink">{tag.name}</span>
                    {tag.matchedTagName ? (
                      <Badge tone="accent">Matches: {tag.matchedTagName}</Badge>
                    ) : (
                      <Badge tone="neutral">New</Badge>
                    )}
                    {tag.reviewStatus === "accepted" ? (
                      <Badge tone="success">Added</Badge>
                    ) : tag.reviewStatus === "rejected" ? (
                      <Badge tone="neutral">Dismissed</Badge>
                    ) : (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            openConfirm(
                              tag.matchedTagId ? "Add existing tag?" : "Create and add tag?",
                              tag.matchedTagId
                                ? `Add tag "${tag.matchedTagName}" to this link?`
                                : `Create a new tag "${tag.name}" and add it to this link?`,
                              tag.matchedTagId ? "Add tag" : "Create & add",
                              {
                                action: "accept_tag",
                                suggestionIndex: idx,
                                expectedEnrichmentId: data.enrichmentId!,
                                expectedVersion: resourceVersion,
                                ...(tag.matchedTagId
                                  ? { existingTagId: tag.matchedTagId }
                                  : { createIfMissing: true }),
                              },
                            )
                          }
                        >
                          {tag.matchedTagId ? "Add" : "Create & add"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            reviewMutation.mutate({
                              resourceId,
                              capturedGen: sessionGeneration,
                              payload: {
                                action: "reject_suggestion",
                                target: "tag",
                                suggestionIndex: idx,
                                expectedEnrichmentId: data.enrichmentId!,
                              },
                            })
                          }
                        >
                          Dismiss
                        </Button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.nextActions.length > 0 ? (
            <div>
              <p className="text-xs font-medium text-ink-muted">Suggested next actions</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink-secondary">
                {data.nextActions.map((action, idx) => (
                  <li key={`${idx}-${action.slice(0, 16)}`}>{action}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.deadlineCandidates.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-ink-muted">
                Possible deadlines (unverified — reminders are not created automatically)
              </p>
              <ul className="space-y-2">
                {data.deadlineCandidates.map((d, idx) => (
                  <li
                    key={`${idx}-${d.label}`}
                    className="space-y-1.5 rounded-xl border border-ai-border/70 bg-surface p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{d.label}</span>
                      {(d.correctedDateIso ?? d.dateIso) ? (
                        <Badge tone={d.isExpired ? "danger" : "warning"}>
                          {d.correctedDateIso ?? d.dateIso}
                          {d.isExpired ? " (past)" : ""}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">{d.precision.replace("_", " ")}</Badge>
                      )}
                      {d.reviewStatus !== "pending" ? (
                        <Badge tone={d.reviewStatus === "rejected" ? "neutral" : "success"}>
                          {d.reviewStatus === "accepted"
                            ? "Confirmed (no reminder yet)"
                            : d.reviewStatus === "corrected"
                              ? "Corrected"
                              : "Dismissed"}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-ink-secondary">Source wording: {d.rawText}</p>
                    <p className="text-xs text-ink-muted">Evidence: “{d.evidence}”</p>
                    {d.timeText || d.timezoneMentioned ? (
                      <p className="text-xs text-ink-muted">
                        Time mentioned: {d.timeText ?? "unspecified"} · Timezone:{" "}
                        {d.timezoneMentioned ?? "unspecified"}
                      </p>
                    ) : null}
                    {d.correctedNote ? (
                      <p className="text-xs text-ink-secondary">Your note: {d.correctedNote}</p>
                    ) : null}

                    {isDeadlineEditValid && editingDeadline.suggestionIndex === idx ? (
                      <div className="mt-2 space-y-2 border-t border-border pt-2">
                        <FormField id={`dl-date-${idx}`} label="Corrected date (YYYY-MM-DD)">
                          {(aria) => (
                            <TextInput
                              {...aria}
                              type="date"
                              disabled={clearDeadlineDate}
                              value={clearDeadlineDate ? "" : correctedDate}
                              onChange={(e) => {
                                setClearDeadlineDate(false);
                                setCorrectedDate(e.target.value);
                              }}
                            />
                          )}
                        </FormField>
                        <label className="flex items-center gap-2 text-xs text-ink-secondary">
                          <input
                            type="checkbox"
                            checked={clearDeadlineDate}
                            onChange={(e) => {
                              setClearDeadlineDate(e.target.checked);
                              if (e.target.checked) setCorrectedDate("");
                            }}
                          />
                          <span>No confirmed date (clear the suggested date)</span>
                        </label>
                        <FormField id={`dl-note-${idx}`} label="Note (optional)">
                          {(aria) => (
                            <TextInput
                              {...aria}
                              value={correctedNote}
                              maxLength={200}
                              onChange={(e) => setCorrectedNote(e.target.value)}
                            />
                          )}
                        </FormField>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="primary"
                            size="sm"
                            loading={reviewMutation.isPending}
                            onClick={() => {
                              if (!isDeadlineEditValid || !editingDeadline) {
                                setEditingDeadline(null);
                                setPanelError(
                                  "These AI suggestions changed while you were editing. Reloaded latest state.",
                                );
                                return;
                              }
                              const trimmedDate = correctedDate.trim();
                              if (!clearDeadlineDate && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
                                setPanelError(
                                  "Enter a valid YYYY-MM-DD date or check “No confirmed date”.",
                                );
                                return;
                              }
                              reviewMutation.mutate({
                                resourceId: editingDeadline.resourceId,
                                capturedGen: editingDeadline.sessionGeneration,
                                payload: {
                                  action: "review_deadline",
                                  suggestionIndex: editingDeadline.suggestionIndex,
                                  decision: "corrected",
                                  ...(clearDeadlineDate
                                    ? { correctedDateIso: null, clearDate: true }
                                    : { correctedDateIso: trimmedDate }),
                                  correctedNote: correctedNote.trim() || null,
                                  expectedEnrichmentId: editingDeadline.enrichmentId,
                                },
                              });
                            }}
                          >
                            Save correction
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setEditingDeadline(null);
                              setClearDeadlineDate(false);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : d.reviewStatus === "pending" ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            reviewMutation.mutate({
                              resourceId,
                              capturedGen: sessionGeneration,
                              payload: {
                                action: "review_deadline",
                                suggestionIndex: idx,
                                decision: "accepted",
                                expectedEnrichmentId: data.enrichmentId!,
                              },
                            })
                          }
                        >
                          Confirm date
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            if (!data.enrichmentId) return;
                            setPanelError(null);
                            setClearDeadlineDate(false);
                            setEditingDeadline({
                              resourceId,
                              enrichmentId: data.enrichmentId,
                              extractionGeneration: data.extractionGeneration,
                              suggestionIndex: idx,
                              sessionGeneration,
                              label: d.label,
                            });
                            setCorrectedDate(d.dateIso ?? "");
                            setCorrectedNote("");
                          }}
                        >
                          Correct
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            reviewMutation.mutate({
                              resourceId,
                              capturedGen: sessionGeneration,
                              payload: {
                                action: "reject_suggestion",
                                target: "deadline",
                                suggestionIndex: idx,
                                expectedEnrichmentId: data.enrichmentId!,
                              },
                            })
                          }
                        >
                          Dismiss
                        </Button>
                      </div>
                    ) : null}
                    {(() => {
                      const elig = getEligibleAiDeadlineDate(d);
                      if (
                        !elig.eligible ||
                        !data.enrichmentId ||
                        data.extractionGeneration === null ||
                        isArchived ||
                        hasActiveReminder
                      ) {
                        return null;
                      }
                      return (
                        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setDeadlineReminderError(null);
                              setDeadlineReminderDraft({
                                localDate: elig.confirmedDateIso ?? "",
                                localTime: "",
                                disambiguation: null,
                                expectedOffsetMinutes: null,
                                expectedTimezone: accountTimezone,
                              });
                              setDeadlineReminderSnap({
                                resourceId,
                                enrichmentId: data.enrichmentId!,
                                extractionGeneration: data.extractionGeneration!,
                                deadlineIndex: idx,
                                reviewStatus: d.reviewStatus as "accepted" | "corrected",
                                confirmedDateIso: elig.confirmedDateIso,
                                label: d.label,
                                rawText: d.rawText,
                                timeText: d.timeText,
                                timezoneMentioned: d.timezoneMentioned,
                                sessionGeneration,
                              });
                            }}
                          >
                            Schedule reminder
                          </Button>
                          {!elig.confirmedDateIso ? (
                            <span className="text-xs text-ink-muted">
                              No confirmed date—choose a date and time manually.
                            </span>
                          ) : (
                            <span className="text-xs text-ink-muted">
                              Prefills date only; choose your revisit time explicitly.
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.uncertaintyNotes.length > 0 ? (
            <div className="border-t border-border pt-2">
              <p className="text-xs font-medium text-ink-muted">Uncertainty notes</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-ink-muted">
                {data.uncertaintyNotes.map((note, idx) => (
                  <li key={`${idx}-${note.slice(0, 16)}`}>{note}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {data.completedAt ? (
            <p className="text-xs text-ink-muted">
              Generated {formatTimestamp(data.completedAt, userTimezone)}
            </p>
          ) : null}
        </div>
      ) : null}

      <Modal
        open={deadlineReminderSnap !== null && !isDeadlineReminderSnapStale}
        onClose={() => {
          if (!scheduleFromDeadlineMutation.isPending) setDeadlineReminderSnap(null);
        }}
        title="Schedule reminder from confirmed deadline"
        description={
          deadlineReminderSnap
            ? `Review the confirmed deadline details and choose an explicit revisit date and time for "${deadlineReminderSnap.label}".`
            : ""
        }
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={scheduleFromDeadlineMutation.isPending}
              onClick={() => setDeadlineReminderSnap(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={scheduleFromDeadlineMutation.isPending}
              onClick={() => {
                if (!deadlineReminderSnap || !isDeadlineReminderSnapValid) {
                  setDeadlineReminderSnap(null);
                  setPanelError(
                    "These AI deadline suggestions changed while the scheduler was open. Please review the latest suggestions.",
                  );
                  return;
                }
                const check = validateReminderDraftForSubmit(
                  deadlineReminderDraft,
                  accountTimezone,
                );
                if (!check.ok) {
                  setDeadlineReminderError(check.message);
                  return;
                }
                scheduleFromDeadlineMutation.mutate({
                  snapshot: deadlineReminderSnap,
                  payload: check.payload,
                });
              }}
            >
              Save reminder
            </Button>
          </div>
        }
      >
        {deadlineReminderSnap ? (
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-surface-subtle/60 p-3 text-xs text-ink-secondary">
              <p>
                <strong className="text-ink">Source wording:</strong> {deadlineReminderSnap.rawText}
              </p>
              <p className="mt-1">
                <strong className="text-ink">Confirmed deadline date:</strong>{" "}
                {deadlineReminderSnap.confirmedDateIso ??
                  "None (cleared or unspecified — choose manually)"}
              </p>
              {deadlineReminderSnap.timeText || deadlineReminderSnap.timezoneMentioned ? (
                <p className="mt-1">
                  Source time hint: {deadlineReminderSnap.timeText ?? "unspecified"} · Source
                  timezone: {deadlineReminderSnap.timezoneMentioned ?? "unspecified"}
                </p>
              ) : (
                <p className="mt-1">
                  No exact time or timezone was confirmed in the source. Choose the revisit time you
                  want below.
                </p>
              )}
            </div>

            <ReminderFormFields
              idPrefix="dl-rem"
              draft={deadlineReminderDraft}
              accountTimezone={accountTimezone}
              onChange={(next) => {
                setDeadlineReminderDraft(next);
                setDeadlineReminderError(null);
              }}
              disabled={scheduleFromDeadlineMutation.isPending}
              error={deadlineReminderError}
            />
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmSnapshot !== null && isSnapshotValid}
        title={confirmSnapshot?.title ?? ""}
        description={confirmSnapshot?.description ?? ""}
        confirmLabel={confirmSnapshot?.confirmLabel ?? "Confirm"}
        cancelLabel="Cancel"
        busy={reviewMutation.isPending}
        onCancel={() => setConfirmSnapshot(null)}
        onConfirm={() => {
          if (reviewMutation.isPending) return;
          if (!confirmSnapshot || !isSnapshotValid) {
            setConfirmSnapshot(null);
            setPanelError(
              "This link or its AI suggestions changed before confirmation. Please review and confirm again.",
            );
            return;
          }
          reviewMutation.mutate({
            resourceId: confirmSnapshot.resourceId,
            payload: confirmSnapshot.payload,
            capturedGen: confirmSnapshot.sessionGeneration,
          });
        }}
      />
    </section>
  );
}
