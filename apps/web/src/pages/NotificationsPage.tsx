import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "../auth-hooks.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { ResourceListSkeleton } from "../components/ui/Skeleton.js";
import { useToast } from "../components/ui/toast-hooks.js";
import { describeQueryError } from "../lib/data-hooks.js";
import {
  notificationsApi,
  type NotificationItemDto,
  type NotificationListResponse,
  type NotificationView,
} from "../lib/notifications-api.js";
import { invalidateDashboard } from "../lib/dashboard-invalidation.js";
import { useTrackActiveOperation } from "../lib/pwa-update-safety.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../lib/query-utils.js";
import { formatTimestamp } from "../lib/resources-api.js";
import { Link } from "../router.js";

export function NotificationsPage() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const accountTimezone = account?.preferences.timezone || "UTC";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();

  const [view, setView] = useState<NotificationView>("unread");
  const [actionError, setActionError] = useState<string | null>(null);

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.notificationsList(userId, view),
    enabled: Boolean(userId),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: NotificationListResponse) => lastPage.nextCursor,
    queryFn: async ({ pageParam, signal }) => {
      const capturedGen = sessionGeneration;
      const res = await notificationsApi.list({ view, limit: 25, cursor: pageParam }, signal);
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load notifications.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
  });

  const pages: NotificationListResponse[] = listQuery.data?.pages ?? [];
  const items: NotificationItemDto[] = pages.flatMap((p) => p.items);
  const unreadCount = pages[0]?.unreadCount ?? 0;
  const latestServerTime = pages[0]?.serverTime;

  const markReadMutation = useMutation({
    mutationFn: async (input: { notificationId: string; capturedGen: number }) =>
      unwrapApiResult(
        await notificationsApi.markRead(input.notificationId),
        "Unable to mark notification as read.",
      ),
    onMutate: () => setActionError(null),
    onSuccess: async (res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      queryClient.setQueryData(queryKeys.notificationUnreadCount(userId), {
        unreadCount: res.unreadCount,
        serverTime: new Date().toISOString(),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
    },
    onError: (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setActionError(describeQueryError(err, "Unable to mark notification as read."));
    },
  });

  const markAllMutation = useMutation({
    mutationFn: async (input: { cutoffAt?: string; capturedGen: number }) =>
      unwrapApiResult(
        await notificationsApi.markAllRead(input.cutoffAt),
        "Unable to mark all notifications as read.",
      ),
    onMutate: () => setActionError(null),
    onSuccess: async (res, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      queryClient.setQueryData(queryKeys.notificationUnreadCount(userId), {
        unreadCount: res.unreadCount,
        serverTime: new Date().toISOString(),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications(userId) }),
        invalidateDashboard(queryClient, userId),
      ]);
      toast.push(
        res.updatedCount === 0
          ? "No unread notifications to clear."
          : `Marked ${res.updatedCount} notification${res.updatedCount === 1 ? "" : "s"} as read.`,
        "success",
      );
    },
    onError: (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setActionError(describeQueryError(err, "Unable to mark all notifications as read."));
    },
  });

  useTrackActiveOperation(
    "notifications-mutations",
    markReadMutation.isPending || markAllMutation.isPending,
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
            Notifications
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            In-app updates for due revisit reminders. Reading a notification does not complete its
            reminder.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          disabled={unreadCount === 0 || markAllMutation.isPending}
          loading={markAllMutation.isPending}
          onClick={() =>
            markAllMutation.mutate({
              ...(latestServerTime ? { cutoffAt: latestServerTime } : {}),
              capturedGen: sessionGeneration,
            })
          }
        >
          Mark all read
        </Button>
      </div>

      <div
        role="tablist"
        aria-label="Notification filter"
        className="flex gap-1 border-b border-border"
      >
        {(["unread", "all"] as const).map((tab) => {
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
              className={`border-b-2 px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                active
                  ? "border-accent text-accent"
                  : "border-transparent text-ink-secondary hover:text-ink"
              }`}
            >
              {tab === "unread" ? `Unread (${unreadCount})` : "All"}
            </button>
          );
        })}
      </div>

      {actionError ? (
        <Alert tone="error">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      {listQuery.isLoading ? (
        <ResourceListSkeleton count={4} />
      ) : listQuery.isError ? (
        <Alert tone="error">
          <p>{describeQueryError(listQuery.error, "Unable to load notifications.")}</p>
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={() => void listQuery.refetch()}>
              Retry
            </Button>
          </div>
        </Alert>
      ) : items.length === 0 ? (
        <EmptyState
          title={view === "unread" ? "No unread notifications" : "No notifications yet"}
          description={
            view === "unread"
              ? "You are all caught up on due revisit reminders."
              : "When a scheduled revisit reminder becomes due, you will see it here."
          }
        />
      ) : (
        <div className="space-y-3">
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-ink/20 bg-surface shadow-[3px_3px_0_0_rgba(33,25,21,0.07)]">
            {items.map((item) => {
              const isUnread = item.readAt === null;
              return (
                <li
                  key={item.id}
                  className={`flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between ${
                    isUnread ? "bg-accent-subtle/40" : "bg-surface"
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {isUnread ? <Badge tone="accent">Unread</Badge> : null}
                      {item.resourceStatus === "archived" ? (
                        <Badge tone="neutral">Archived link</Badge>
                      ) : null}
                      <Link
                        to={`/app/resources/${item.resourceId}`}
                        className="break-words text-sm font-medium text-ink hover:text-accent hover:underline"
                      >
                        {item.title}
                      </Link>
                    </div>
                    <p className="text-xs text-ink-secondary">
                      Reminder due {formatTimestamp(item.dueAt, accountTimezone)} · Scheduled in{" "}
                      {item.scheduledTimezone}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Link
                      to={`/app/resources/${item.resourceId}`}
                      className="rounded px-2 py-1 text-xs font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Open link
                    </Link>
                    {isUnread ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={markReadMutation.isPending}
                        onClick={() =>
                          markReadMutation.mutate({
                            notificationId: item.id,
                            capturedGen: sessionGeneration,
                          })
                        }
                      >
                        Mark read
                      </Button>
                    ) : (
                      <span className="text-xs text-ink-muted">Read</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {listQuery.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                loading={listQuery.isFetchingNextPage}
                onClick={() => void listQuery.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
