import {
  formatTimestamp,
  getResourceDisplayTitle,
  resourcesApi,
  type ResourceProgressStatus,
} from "../lib/resources-api.js";
import { validateAndNormalizeResourceUrl } from "@saved-resources/shared/resource-url";
import type { EnrichmentStatus, ExtractionStatus } from "@saved-resources/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { captureExpectedAuthContext, type CapturedAuthContext } from "../api.js";
import { useAuth } from "../auth-hooks.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge, type BadgeTone } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { FormField, TextInput } from "../components/ui/Field.js";
import {
  IconArchive,
  IconBell,
  IconClock,
  IconFolder,
  IconPlus,
  IconStar,
} from "../components/ui/Icons.js";
import { Modal } from "../components/ui/Modal.js";
import { Skeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import {
  dashboardApi,
  type DashboardReminderPreviewDto,
  type DashboardResourcePreviewDto,
  type DashboardResponseDto,
} from "../lib/dashboard-api.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { invalidateRelatedResources } from "../lib/related-invalidation.js";
import { notificationsApi } from "../lib/notifications-api.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../lib/query-utils.js";
import { remindersApi } from "../lib/reminders-api.js";
import { useTrackActiveOperation, useTrackUnsavedWork } from "../lib/pwa-update-safety.js";
import { Link } from "../router.js";

function progressBadgeMeta(status: ResourceProgressStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case "completed":
      return { label: "Completed", tone: "success" };
    case "reviewed":
      return { label: "Reviewed", tone: "accent" };
    default:
      return { label: "Unreviewed", tone: "neutral" };
  }
}

function extractionBadgeMeta(status: ExtractionStatus): { label: string; tone: BadgeTone } | null {
  switch (status) {
    case "queued":
      return { label: "Extraction queued", tone: "neutral" };
    case "processing":
      return { label: "Extracting", tone: "accent" };
    case "extracted":
      return { label: "Extracted", tone: "success" };
    case "limited":
      return { label: "Extraction limited", tone: "warning" };
    case "failed":
      return { label: "Extraction failed", tone: "danger" };
    default:
      return null;
  }
}

function enrichmentBadgeMeta(status: EnrichmentStatus): { label: string; tone: BadgeTone } | null {
  switch (status) {
    case "queued":
      return { label: "AI queued", tone: "neutral" };
    case "processing":
      return { label: "AI enriching", tone: "ai" };
    case "completed":
      return { label: "AI ready", tone: "ai" };
    case "quota_limited":
      return { label: "AI quota limit", tone: "warning" };
    case "failed":
      return { label: "AI failed", tone: "danger" };
    case "disabled":
      return { label: "AI disabled", tone: "neutral" };
    default:
      return null;
  }
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) return error.message || fallback;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function DashboardSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading dashboard" className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {Array.from({ length: 7 }).map((_, idx) => (
          <div key={idx} className="rounded-xl border border-border bg-surface p-3.5">
            <Skeleton className="h-3.5 w-16" />
            <Skeleton className="mt-2.5 h-7 w-10" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-surface p-5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="mt-4 h-16 w-full" />
        </div>
        <div className="rounded-xl border border-border bg-surface p-5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="mt-4 h-16 w-full" />
        </div>
      </div>
    </div>
  );
}

function StatTile({
  label,
  value,
  to,
  onClick,
  tone = "default",
}: {
  label: string;
  value: number;
  to?: string;
  onClick?: () => void;
  tone?: "default" | "danger" | "accent";
}) {
  const valueClass =
    tone === "danger" && value > 0
      ? "text-danger"
      : tone === "accent" && value > 0
        ? "text-accent"
        : "text-ink";
  const borderClass =
    tone === "danger" && value > 0
      ? "border-2 border-danger-border bg-danger-subtle/50"
      : tone === "accent" && value > 0
        ? "border border-ink/25 bg-accent-subtle/40 shadow-[2px_2px_0_0_rgba(33,25,21,0.06)]"
        : "border border-ink/20 bg-surface shadow-[2px_2px_0_0_rgba(33,25,21,0.06)]";
  const tileClass = `block w-full rounded-2xl p-3.5 text-left transition-none hover:border-ink/50 hover:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${borderClass}`;
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={tileClass}>
        <p className="text-xs font-medium text-ink-secondary">{label}</p>
        <p className={`mt-1 font-display text-2xl font-bold tabular-nums ${valueClass}`}>{value}</p>
      </button>
    );
  }
  return (
    <Link to={to ?? "/app/dashboard"} className={tileClass}>
      <p className="text-xs font-medium text-ink-secondary">{label}</p>
      <p className={`mt-1 font-display text-2xl font-bold tabular-nums ${valueClass}`}>{value}</p>
    </Link>
  );
}

function QuickSaveCard({ userId, onSaved }: { userId: string; onSaved: () => Promise<void> }) {
  const { isCurrentSession } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const submittingRef = useRef(false);
  useTrackUnsavedWork("dashboard-quick-save", Boolean(urlInput.trim()));

  const hasQueryParams = (() => {
    const trimmed = urlInput.trim();
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      return parsed.search.length > 1;
    } catch {
      return trimmed.includes("?");
    }
  })();

  const saveMutation = useMutation({
    mutationFn: async (input: {
      url: string;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await resourcesApi.create({ url: input.url }, input.authContext),
        "Unable to save this link right now.",
      ),
    onSuccess: async (created, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      setUrlInput("");
      setError(null);
      setDuplicateId(null);
      setSavedId(created.id);
      queryClient.setQueryData(queryKeys.resourceDetail(userId, created.id), created);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        onSaved(),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Link saved.", "success");
    },
    onError: (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setSavedId(null);
      if (err instanceof ApiRequestError && err.status === 409) {
        setDuplicateId(err.existingResourceId ?? null);
        setError("You already saved this link.");
        return;
      }
      setDuplicateId(null);
      setError(describeError(err, "Unable to save this link right now."));
    },
    onSettled: () => {
      submittingRef.current = false;
    },
  });
  useTrackActiveOperation("dashboard-quick-save-submit", saveMutation.isPending);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saveMutation.isPending) return;
    setError(null);
    setDuplicateId(null);
    setSavedId(null);

    const check = validateAndNormalizeResourceUrl(urlInput);
    if (!check.valid) {
      setError(check.error);
      return;
    }

    const authContext = captureExpectedAuthContext();
    const capturedGen = authContext?.generation ?? 0;
    submittingRef.current = true;
    saveMutation.mutate({ url: check.originalUrl, capturedGen, authContext });
  };

  return (
    <section
      aria-labelledby="quick-save-heading"
      className="rounded-2xl border-2 border-ink bg-surface p-4 shadow-[4px_4px_0_0_var(--color-ink)] sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="quick-save-heading" className="text-base font-semibold text-ink">
            Quick save
          </h2>
          <p className="mt-0.5 text-sm text-ink-secondary">
            Save any web link immediately — no page fetching or AI required.
          </p>
        </div>
        <Link
          to="/app/resources/new"
          className={buttonClassName({ variant: "secondary", size: "sm" })}
        >
          <IconPlus className="h-3.5 w-3.5" />
          <span>Full form</span>
        </Link>
      </div>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <div className="min-w-0 flex-1">
          <FormField
            id="dashboard-quick-save-url"
            label="Link URL"
            required
            hint={
              hasQueryParams
                ? "Query parameters detected. Extraction will wait for your explicit privacy confirmation."
                : "Paste a URL to add it to your Inbox."
            }
          >
            {(ariaProps) => (
              <TextInput
                {...ariaProps}
                name="url"
                type="url"
                inputMode="url"
                placeholder="https://example.com/article"
                autoComplete="url"
                disabled={saveMutation.isPending}
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (error) setError(null);
                  if (duplicateId) setDuplicateId(null);
                  if (savedId) setSavedId(null);
                }}
              />
            )}
          </FormField>
        </div>
        <Button
          type="submit"
          variant="primary"
          loading={saveMutation.isPending}
          className="shrink-0 sm:mb-[1.375rem]"
        >
          {saveMutation.isPending ? "Saving..." : "Save link"}
        </Button>
      </form>

      {error ? (
        <Alert tone="error" className="mt-3">
          <p>{error}</p>
          {duplicateId ? (
            <p className="mt-1">
              <Link
                to={`/app/resources/${encodeURIComponent(duplicateId)}`}
                className="font-medium underline"
              >
                Open existing saved link
              </Link>
            </p>
          ) : null}
        </Alert>
      ) : null}

      {savedId ? (
        <Alert tone="success" className="mt-3">
          <p>
            Link saved to your Inbox.{" "}
            <Link
              to={`/app/resources/${encodeURIComponent(savedId)}`}
              className="font-medium underline"
            >
              Open details
            </Link>
          </p>
        </Alert>
      ) : null}
    </section>
  );
}

export function DashboardPage() {
  const { account, isCurrentSession } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const queryClient = useQueryClient();
  const toast = useToast();
  const userId = account?.user.id ?? "";

  const [actionError, setActionError] = useState<string | null>(null);
  const [busyResourceId, setBusyResourceId] = useState<string | null>(null);
  const [busyReminderId, setBusyReminderId] = useState<string | null>(null);
  const [busyNotificationId, setBusyNotificationId] = useState<string | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<DashboardResourcePreviewDto | null>(null);
  const processingSectionRef = useRef<HTMLElement>(null);
  const processingHeadingRef = useRef<HTMLHeadingElement>(null);

  const dashboardQuery = useQuery<DashboardResponseDto>({
    queryKey: queryKeys.dashboard(userId),
    enabled: Boolean(userId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return false;
      }
      const activeCount = query.state.data?.summary.processingActive ?? 0;
      return activeCount > 0 ? 20_000 : 60_000;
    },
    queryFn: async ({ signal }) => {
      const authContext = captureExpectedAuthContext();
      const capturedGen = authContext?.generation ?? 0;
      const result = await dashboardApi.get(signal);
      if (!result.ok || !result.data) {
        const apiError = new ApiRequestError(result, "Unable to load your dashboard.");
        if (isCurrentSession(capturedGen)) {
          handleAuthExpiry(apiError, capturedGen);
        }
        throw apiError;
      }
      // Keep the shared AppShell unread badge in sync without triggering a duplicate poll.
      if (isCurrentSession(capturedGen)) {
        queryClient.setQueryData(queryKeys.notificationUnreadCount(userId), {
          unreadCount: result.data.summary.unreadNotifications,
          serverTime: result.data.serverTime,
        });
      }
      return result.data;
    },
  });

  // Refresh stale dashboard data immediately when the user returns to a visible tab.
  const { refetch: refetchDashboard, isStale: isDashboardStale } = dashboardQuery;
  useEffect(() => {
    if (!userId || typeof document === "undefined") return;
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && isDashboardStale) {
        void refetchDashboard();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [userId, isDashboardStale, refetchDashboard]);

  const scrollToProcessingOverview = useCallback(() => {
    const section = processingSectionRef.current;
    const heading = processingHeadingRef.current;
    if (!section) return;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
    heading?.focus({ preventScroll: true });
  }, []);

  const refreshDashboardAndLibrary = async () => {
    await Promise.all([
      invalidateDashboard(queryClient, userId),
      queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
    ]);
  };

  const resourcePatchMutation = useMutation({
    mutationFn: async (input: {
      resource: DashboardResourcePreviewDto;
      patch: {
        progressStatus?: ResourceProgressStatus;
        isFavourite?: boolean;
        status?: "active" | "archived";
      };
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await resourcesApi.update(
          input.resource.id,
          { expectedVersion: input.resource.version, ...input.patch },
          input.authContext,
        ),
        "Unable to update this link.",
      ),
    onMutate: ({ resource }) => {
      setActionError(null);
      setBusyResourceId(resource.id);
    },
    onSuccess: async (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (vars.patch.status !== undefined) {
        void invalidateRelatedResources(queryClient, userId);
      }
      queryClient.setQueryData(queryKeys.resourceDetail(userId, updated.id), updated);
      setArchiveTarget(null);
      await Promise.all([
        invalidateDashboard(queryClient, userId),
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
        ...(vars.patch.status !== undefined || vars.patch.progressStatus === "completed"
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) })]
          : []),
        ...(vars.patch.status !== undefined
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) })]
          : []),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      if (vars.patch.status === "archived") toast.push("Link archived.", "success");
      else if (vars.patch.isFavourite !== undefined) {
        toast.push(
          updated.isFavourite ? "Added to favourites." : "Removed from favourites.",
          "success",
        );
      } else if (vars.patch.progressStatus === "reviewed") {
        toast.push("Marked as reviewed.", "success");
      } else if (vars.patch.progressStatus === "completed") {
        toast.push("Marked as completed.", "success");
      }
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      setArchiveTarget(null);
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError("This link changed in another tab. Dashboard refreshed with latest data.");
        await refreshDashboardAndLibrary();
        return;
      }
      setActionError(describeError(error, "Unable to update this link."));
    },
    onSettled: (_data, _err, vars) => {
      if (isCurrentSession(vars.capturedGen)) setBusyResourceId(null);
    },
  });

  const completeReminderMutation = useMutation({
    mutationFn: async (input: {
      reminder: DashboardReminderPreviewDto;
      capturedGen: number;
      authContext: CapturedAuthContext | null;
    }) =>
      unwrapApiResult(
        await remindersApi.complete(
          input.reminder.resourceId,
          { reminderId: input.reminder.id, expectedVersion: input.reminder.version },
          input.authContext,
        ),
        "Unable to complete reminder.",
      ),
    onMutate: ({ reminder }) => {
      setActionError(null);
      setBusyReminderId(reminder.id);
    },
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      await Promise.all([
        invalidateDashboard(queryClient, userId),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.resourceDetail(userId, vars.reminder.resourceId),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.resourceList(userId) }),
      ]);
      if (!isCurrentSession(vars.capturedGen)) return;
      toast.push("Reminder completed.", "success");
    },
    onError: async (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      if (error instanceof ApiRequestError && error.status === 409) {
        setActionError("This reminder was already updated elsewhere. Dashboard refreshed.");
        await Promise.all([
          invalidateDashboard(queryClient, userId),
          queryClient.invalidateQueries({ queryKey: queryKeys.reminders(userId) }),
        ]);
        return;
      }
      setActionError(describeError(error, "Unable to complete reminder."));
    },
    onSettled: (_data, _err, vars) => {
      if (isCurrentSession(vars.capturedGen)) setBusyReminderId(null);
    },
  });

  const markNotifReadMutation = useMutation({
    mutationFn: async (input: { notificationId: string; capturedGen: number }) =>
      unwrapApiResult(
        await notificationsApi.markRead(input.notificationId),
        "Unable to mark notification as read.",
      ),
    onMutate: ({ notificationId }) => {
      setActionError(null);
      setBusyNotificationId(notificationId);
    },
    onSuccess: async (_res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      await Promise.all([
        invalidateDashboard(queryClient, userId),
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
      ]);
    },
    onError: (error, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(error, vars.capturedGen)) return;
      setActionError(describeError(error, "Unable to mark notification as read."));
    },
    onSettled: (_data, _err, vars) => {
      if (isCurrentSession(vars.capturedGen)) setBusyNotificationId(null);
    },
  });

  const triggerResourcePatch = (
    resource: DashboardResourcePreviewDto,
    patch: {
      progressStatus?: ResourceProgressStatus;
      isFavourite?: boolean;
      status?: "active" | "archived";
    },
  ) => {
    const authContext = captureExpectedAuthContext();
    resourcePatchMutation.mutate({
      resource,
      patch,
      capturedGen: authContext?.generation ?? 0,
      authContext,
    });
  };

  const triggerCompleteReminder = (reminder: DashboardReminderPreviewDto) => {
    const authContext = captureExpectedAuthContext();
    completeReminderMutation.mutate({
      reminder,
      capturedGen: authContext?.generation ?? 0,
      authContext,
    });
  };

  useTrackUnsavedWork("dashboard-archive-dialog", archiveTarget !== null);
  useTrackActiveOperation(
    "dashboard-mutations",
    resourcePatchMutation.isPending ||
      completeReminderMutation.isPending ||
      markNotifReadMutation.isPending,
  );

  const data = dashboardQuery.data;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Actionable overview of your saved links, reminders, processing, and notifications.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/app" className={buttonClassName({ variant: "secondary", size: "sm" })}>
            Open library
          </Link>
          <Link
            to="/app/reminders"
            className={buttonClassName({ variant: "secondary", size: "sm" })}
          >
            All reminders
          </Link>
        </div>
      </header>

      <QuickSaveCard
        userId={userId}
        onSaved={() => {
          void invalidateRelatedResources(queryClient, userId);
          return invalidateDashboard(queryClient, userId);
        }}
      />

      {actionError ? (
        <Alert tone="error" title="Action could not be completed">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      {dashboardQuery.isLoading ? (
        <DashboardSkeleton />
      ) : !data ? (
        <Alert tone="error" title="Unable to load dashboard">
          <p>
            {describeError(
              dashboardQuery.error,
              "We could not load your workspace summary right now. Please try again.",
            )}
          </p>
          <div className="mt-3">
            <Button
              variant="secondary"
              size="sm"
              loading={dashboardQuery.isFetching}
              onClick={() => void dashboardQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        </Alert>
      ) : (
        <div className="space-y-6">
          {dashboardQuery.isError ? (
            <Alert tone="warning" title="Refresh paused">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {describeError(
                    dashboardQuery.error,
                    "Unable to refresh dashboard right now. Showing your last loaded data.",
                  )}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={dashboardQuery.isFetching}
                  onClick={() => void dashboardQuery.refetch()}
                >
                  Retry
                </Button>
              </div>
            </Alert>
          ) : null}
          {data.summary.activeResources === 0 && data.summary.archivedResources === 0 ? (
            <Alert tone="info" title="Welcome to SaveDue">
              <p>
                Save your first link above using just a URL. From there you can organise it with
                categories, tags, and private notes, schedule a revisit reminder, or enable optional
                AI enrichment in Account settings.
              </p>
            </Alert>
          ) : null}

          <section aria-labelledby="dashboard-overview-heading">
            <h2 id="dashboard-overview-heading" className="sr-only">
              Workspace summary counts
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
              <StatTile label="Active links" value={data.summary.activeResources} to="/app" />
              <StatTile label="Unreviewed" value={data.summary.unreviewedResources} to="/app" />
              <StatTile
                label="Overdue"
                value={data.summary.overdueReminders}
                to="/app/reminders"
                tone="danger"
              />
              <StatTile
                label="Upcoming"
                value={data.summary.upcomingReminders}
                to="/app/reminders"
              />
              <StatTile
                label="Processing"
                value={data.summary.processingActive}
                onClick={scrollToProcessingOverview}
                tone="accent"
              />
              <StatTile
                label="Favourites"
                value={data.summary.favourites}
                to="/app?isFavourite=true"
              />
              <StatTile
                label="Unread"
                value={data.summary.unreadNotifications}
                to="/app/notifications"
                tone="accent"
              />
            </div>
          </section>

          {/* Actionable Reminders (Overdue prioritised ahead of Upcoming) */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section
              aria-labelledby="dashboard-overdue-heading"
              className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="dashboard-overdue-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <IconClock className="h-4 w-4 text-danger" />
                  <span>Overdue reminders</span>
                </h2>
                <Link
                  to="/app/reminders"
                  className="text-xs font-medium text-accent hover:underline"
                >
                  View all ({data.summary.overdueReminders})
                </Link>
              </div>
              {data.overdueReminders.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No overdue reminders"
                    description="You are caught up on scheduled revisits."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.overdueReminders.map((rem) => {
                    const title = getResourceDisplayTitle(rem.resource);
                    const isBusy = busyReminderId === rem.id;
                    return (
                      <li
                        key={rem.id}
                        className="flex flex-wrap items-start justify-between gap-3 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/resources/${encodeURIComponent(rem.resourceId)}`}
                            className="font-medium text-ink hover:text-accent hover:underline"
                          >
                            {title}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                            <Badge tone="danger">Overdue</Badge>
                            <span>{formatTimestamp(rem.dueAt, data.accountTimezone)}</span>
                            {rem.scheduledTimezone !== data.accountTimezone ? (
                              <span>({rem.scheduledTimezone})</span>
                            ) : null}
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={isBusy}
                          onClick={() => triggerCompleteReminder(rem)}
                        >
                          Complete
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              aria-labelledby="dashboard-upcoming-heading"
              className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="dashboard-upcoming-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <IconClock className="h-4 w-4 text-accent" />
                  <span>Upcoming reminders</span>
                </h2>
                <Link
                  to="/app/reminders"
                  className="text-xs font-medium text-accent hover:underline"
                >
                  View all ({data.summary.upcomingReminders})
                </Link>
              </div>
              {data.upcomingReminders.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No upcoming reminders"
                    description="Schedule a revisit reminder from any saved link detail page."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.upcomingReminders.map((rem) => {
                    const title = getResourceDisplayTitle(rem.resource);
                    const isBusy = busyReminderId === rem.id;
                    return (
                      <li
                        key={rem.id}
                        className="flex flex-wrap items-start justify-between gap-3 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/resources/${encodeURIComponent(rem.resourceId)}`}
                            className="font-medium text-ink hover:text-accent hover:underline"
                          >
                            {title}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                            <Badge tone="accent">Scheduled</Badge>
                            <span>{formatTimestamp(rem.dueAt, data.accountTimezone)}</span>
                            {rem.scheduledTimezone !== data.accountTimezone ? (
                              <span>({rem.scheduledTimezone})</span>
                            ) : null}
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={isBusy}
                          onClick={() => triggerCompleteReminder(rem)}
                        >
                          Complete
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Inbox Triage */}
          <section
            aria-labelledby="dashboard-inbox-heading"
            className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="dashboard-inbox-heading" className="text-base font-semibold text-ink">
                Inbox triage
              </h2>
              <Link to="/app" className="text-xs font-medium text-accent hover:underline">
                Open library ({data.summary.unreviewedResources} unreviewed)
              </Link>
            </div>
            {data.inboxResources.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title="Inbox is empty"
                  description="No unreviewed active links waiting for triage."
                />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {data.inboxResources.map((item) => {
                  const title = getResourceDisplayTitle(item);
                  const isBusy = busyResourceId === item.id;
                  const extBadge = extractionBadgeMeta(item.extractionStatus);
                  const enrBadge = enrichmentBadgeMeta(item.enrichmentStatus);
                  return (
                    <li key={item.id} className="space-y-2.5 py-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/resources/${encodeURIComponent(item.id)}`}
                            className="font-medium text-ink hover:text-accent hover:underline"
                          >
                            {title}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                            <Badge tone="neutral">Unreviewed</Badge>
                            {item.categoryName ? (
                              <span className="inline-flex items-center gap-1">
                                <IconFolder className="h-3.5 w-3.5" />
                                {item.categoryName}
                              </span>
                            ) : null}
                            {extBadge ? <Badge tone={extBadge.tone}>{extBadge.label}</Badge> : null}
                            {enrBadge ? <Badge tone={enrBadge.tone}>{enrBadge.label}</Badge> : null}
                            <span>
                              Saved {formatTimestamp(item.createdAt, data.accountTimezone)}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => triggerResourcePatch(item, { progressStatus: "reviewed" })}
                        >
                          Mark reviewed
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            triggerResourcePatch(item, { progressStatus: "completed" })
                          }
                        >
                          Mark completed
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          aria-pressed={item.isFavourite}
                          onClick={() =>
                            triggerResourcePatch(item, { isFavourite: !item.isFavourite })
                          }
                        >
                          <IconStar filled={item.isFavourite} className="h-3.5 w-3.5" />
                          <span>{item.isFavourite ? "Unfavourite" : "Favourite"}</span>
                        </Button>
                        <Link
                          to={`/app/resources/${encodeURIComponent(item.id)}`}
                          className={buttonClassName({ variant: "ghost", size: "sm" })}
                        >
                          <IconClock className="h-3.5 w-3.5" />
                          <span>Reminder</span>
                        </Link>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => setArchiveTarget(item)}
                        >
                          <IconArchive className="h-3.5 w-3.5" />
                          <span>Archive</span>
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Recent Saves & Favourites */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section
              aria-labelledby="dashboard-recent-heading"
              className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="dashboard-recent-heading" className="text-base font-semibold text-ink">
                  Recent saves
                </h2>
                <Link to="/app" className="text-xs font-medium text-accent hover:underline">
                  View library
                </Link>
              </div>
              {data.recentResources.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No saved links yet"
                    description="Use Quick save above to add your first resource."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.recentResources.map((item) => {
                    const prog = progressBadgeMeta(item.progressStatus);
                    const ext = extractionBadgeMeta(item.extractionStatus);
                    const enr = enrichmentBadgeMeta(item.enrichmentStatus);
                    return (
                      <li key={item.id} className="py-3">
                        <Link
                          to={`/app/resources/${encodeURIComponent(item.id)}`}
                          className="font-medium text-ink hover:text-accent hover:underline"
                        >
                          {getResourceDisplayTitle(item)}
                        </Link>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                          <Badge tone={prog.tone}>{prog.label}</Badge>
                          {ext ? <Badge tone={ext.tone}>{ext.label}</Badge> : null}
                          {enr ? <Badge tone={enr.tone}>{enr.label}</Badge> : null}
                          {item.categoryName ? <span>{item.categoryName}</span> : null}
                          <span>{formatTimestamp(item.createdAt, data.accountTimezone)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              aria-labelledby="dashboard-favourites-heading"
              className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="dashboard-favourites-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <IconStar filled className="h-4 w-4 text-star" />
                  <span>Favourites</span>
                </h2>
                <Link
                  to="/app?isFavourite=true"
                  className="text-xs font-medium text-accent hover:underline"
                >
                  View all ({data.summary.favourites})
                </Link>
              </div>
              {data.favourites.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No favourites yet"
                    description="Star important links to keep them pinned here."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.favourites.map((item) => {
                    const isBusy = busyResourceId === item.id;
                    return (
                      <li key={item.id} className="flex items-start justify-between gap-2 py-3">
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/resources/${encodeURIComponent(item.id)}`}
                            className="font-medium text-ink hover:text-accent hover:underline"
                          >
                            {getResourceDisplayTitle(item)}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                            {item.categoryName ? <span>{item.categoryName}</span> : null}
                            <span>{formatTimestamp(item.createdAt, data.accountTimezone)}</span>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          aria-label={`Remove ${getResourceDisplayTitle(item)} from favourites`}
                          onClick={() => triggerResourcePatch(item, { isFavourite: false })}
                        >
                          <IconStar filled className="h-4 w-4 text-star" />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Processing Overview & Notifications */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section
              ref={processingSectionRef}
              id="dashboard-processing"
              aria-labelledby="dashboard-processing-heading"
              className="scroll-mt-4 rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  ref={processingHeadingRef}
                  id="dashboard-processing-heading"
                  tabIndex={-1}
                  className="text-base font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Processing overview
                </h2>
                <Link to="/settings" className="text-xs font-medium text-accent hover:underline">
                  AI settings
                </Link>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">Extraction waiting</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.extractionWaiting}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">Extracted</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.extractionCompleted}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">Extraction issues</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.extractionFailedOrLimited}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">AI waiting</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.enrichmentWaiting}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">AI ready</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.enrichmentCompleted}
                  </dd>
                </div>
                <div className="rounded-lg bg-surface-subtle p-2.5">
                  <dt className="text-ink-secondary">Manual links</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                    {data.processing.manualResources}
                  </dd>
                </div>
                {data.processing.pendingAutoEnrichment > 0 ? (
                  <div className="rounded-lg bg-surface-subtle p-2.5">
                    <dt className="text-ink-secondary">Waiting for AI</dt>
                    <dd className="mt-0.5 text-base font-semibold text-ink tabular-nums">
                      {data.processing.pendingAutoEnrichment}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {!data.processing.serverAiAvailable ? (
                <p className="mt-3 text-xs text-ink-secondary">
                  AI suggestions are currently unavailable. Manual saving and organisation continue
                  to work normally.
                </p>
              ) : !data.processing.userAiEnabled ? (
                <p className="mt-3 text-xs text-ink-secondary">
                  AI enrichment is turned off for your account. Enable it in{" "}
                  <Link to="/settings" className="font-medium text-accent underline">
                    Account settings
                  </Link>{" "}
                  if you want automatic summaries and suggestions.
                </p>
              ) : null}
              {data.processing.items.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No active processing"
                    description="No links are currently queued, enriching, or reporting extraction issues."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.processing.items.map((item) => {
                    const ext = extractionBadgeMeta(item.extractionStatus);
                    const enr = enrichmentBadgeMeta(item.enrichmentStatus);
                    return (
                      <li key={item.id} className="py-2.5">
                        <Link
                          to={`/app/resources/${encodeURIComponent(item.id)}`}
                          className="text-sm font-medium text-ink hover:text-accent hover:underline"
                        >
                          {getResourceDisplayTitle(item)}
                        </Link>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                          {ext ? <Badge tone={ext.tone}>{ext.label}</Badge> : null}
                          {enr ? <Badge tone={enr.tone}>{enr.label}</Badge> : null}
                          {item.autoEnrichmentPending ? (
                            <Badge tone="neutral">Preparing for AI</Badge>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              aria-labelledby="dashboard-notifications-heading"
              className="rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="dashboard-notifications-heading"
                  className="flex items-center gap-2 text-base font-semibold text-ink"
                >
                  <IconBell className="h-4 w-4 text-accent" />
                  <span>Notifications</span>
                </h2>
                <Link
                  to="/app/notifications"
                  className="text-xs font-medium text-accent hover:underline"
                >
                  View all ({data.summary.unreadNotifications} unread)
                </Link>
              </div>
              {data.notifications.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No notifications yet"
                    description="Due reminder notifications will appear here without auto-clearing."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-border">
                  {data.notifications.map((notif) => {
                    const isUnread = notif.readAt === null;
                    const isBusy = busyNotificationId === notif.id;
                    return (
                      <li key={notif.id} className="flex items-start justify-between gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/app/resources/${encodeURIComponent(notif.resourceId)}`}
                            className={`block hover:text-accent hover:underline ${
                              isUnread ? "font-semibold text-ink" : "font-medium text-ink-secondary"
                            }`}
                          >
                            {notif.title}
                          </Link>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                            {isUnread ? (
                              <Badge tone="accent">Unread</Badge>
                            ) : (
                              <Badge tone="neutral">Read</Badge>
                            )}
                            <span>Due {formatTimestamp(notif.dueAt, data.accountTimezone)}</span>
                          </div>
                        </div>
                        {isUnread ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={isBusy}
                            onClick={() => {
                              const ctx = captureExpectedAuthContext();
                              markNotifReadMutation.mutate({
                                notificationId: notif.id,
                                capturedGen: ctx?.generation ?? 0,
                              });
                            }}
                          >
                            Mark read
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      <Modal
        open={archiveTarget !== null}
        onClose={() => setArchiveTarget(null)}
        title="Archive this link?"
        description="Archived links leave your active library and dashboard. Any scheduled reminder will be cancelled."
        dismissible={!resourcePatchMutation.isPending}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={resourcePatchMutation.isPending}
              onClick={() => setArchiveTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={resourcePatchMutation.isPending}
              onClick={() => {
                if (archiveTarget) {
                  triggerResourcePatch(archiveTarget, { status: "archived" });
                }
              }}
            >
              Archive link
            </Button>
          </>
        }
      >
        {archiveTarget ? (
          <p className="text-sm text-ink-secondary">
            You can restore{" "}
            <strong className="text-ink">{getResourceDisplayTitle(archiveTarget)}</strong> from your
            archived library filter at any time.
          </p>
        ) : null}
      </Modal>
    </div>
  );
}
