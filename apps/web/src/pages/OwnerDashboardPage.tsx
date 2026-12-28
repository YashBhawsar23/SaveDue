import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth-hooks.js";
import { Alert } from "../components/ui/Alert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { buttonClassName } from "../components/ui/button-styles.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { IconShield } from "../components/ui/Icons.js";
import { Skeleton } from "../components/ui/Skeleton.js";
import {
  getOwnerCapabilityGeneration,
  isOwnerCapabilityActive,
  ownerApi,
  setOwnerCapabilityActive,
} from "../lib/owner-api.js";
import { queryKeys } from "../lib/query-keys.js";
import { ApiRequestError, useAuthExpiryRedirect } from "../lib/query-utils.js";
import { Link } from "../router.js";

const utcDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return `${utcDateTimeFormatter.format(date)} UTC`;
}

function isServiceUnavailableError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 503;
}

function isRateLimitedError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 429;
}

function StatCard({ label, value, detail }: { label: string; value: number; detail: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-ink/20 bg-surface p-4 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)]">
      <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">{label}</p>
      <p className="mt-1.5 font-display text-2xl font-bold tracking-tight text-ink tabular-nums">
        {value}
      </p>
      <p className="mt-1 text-xs text-ink-secondary">{detail}</p>
    </div>
  );
}

function OwnerAccessUnavailable({ description }: { description: string }) {
  return (
    <div className="mx-auto max-w-xl py-8">
      <EmptyState
        icon={<IconShield className="h-6 w-6 text-ink-secondary" />}
        title="Owner access unavailable"
        description={description}
        action={
          <Link to="/app/dashboard" className={buttonClassName({ variant: "primary" })}>
            Back to Dashboard
          </Link>
        }
      />
    </div>
  );
}

function OwnerDashboardContent({
  userId,
  sessionGeneration,
}: {
  userId: string;
  sessionGeneration: number;
}) {
  const { isCurrentSession } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const queryClient = useQueryClient();
  const pageSize = 25;

  // In-memory pagination stack only — never written to URL or browser storage.
  // Remounting via parent key automatically resets cursorStack on any session or owner transition.
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const authExpiredRef = useRef(false);
  const revokedRef = useRef(false);
  const currentCursor = cursorStack[cursorStack.length - 1] ?? null;
  const pageNumber = cursorStack.length;

  const isRevoked = revokedNotice !== null;

  // Cancel in-flight owner queries on unmount/StrictMode simulated cleanup WITHOUT
  // marking genuine revocation or reactivating owner capability inside component setup.
  useEffect(() => {
    return () => {
      void queryClient.cancelQueries({ queryKey: queryKeys.owner(userId) });
    };
  }, [queryClient, userId]);

  const handleExpiryOnce = (apiError: ApiRequestError, capturedGen: number): boolean => {
    if (apiError.status === 401 || apiError.status === 409) {
      if (authExpiredRef.current) return true;
      authExpiredRef.current = true;
      setAuthExpired(true);
      setOwnerCapabilityActive(false);
      void queryClient.cancelQueries({ queryKey: queryKeys.owner(userId) });
      queryClient.removeQueries({ queryKey: queryKeys.owner(userId) });
      return handleAuthExpiry(apiError, capturedGen);
    }
    return false;
  };

  const purgeAndLatchRevoked = (status: number) => {
    revokedRef.current = true;
    setOwnerCapabilityActive(false);
    setCursorStack([null]);
    setRevokedNotice(
      status === 404
        ? "Owner administration is currently disabled on this server."
        : "Your account does not have owner access to this page.",
    );
    void queryClient.cancelQueries({ queryKey: queryKeys.owner(userId) });
    queryClient.removeQueries({ queryKey: queryKeys.owner(userId) });
  };

  const overviewQuery = useQuery({
    queryKey: queryKeys.ownerOverview(userId),
    enabled: Boolean(userId) && !isRevoked && !authExpired,
    retry: false,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const capturedOwnerGen = getOwnerCapabilityGeneration();
      const res = await ownerApi.getOverview(signal, capturedGen, capturedOwnerGen);
      if (signal.aborted || res.aborted || revokedRef.current) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen) || !isOwnerCapabilityActive(capturedOwnerGen)) {
        throw new DOMException("Owner capability changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load account overview metrics.");
        handleExpiryOnce(apiError, capturedGen);
        if (apiError.status === 403 || apiError.status === 404) {
          purgeAndLatchRevoked(apiError.status);
        }
        throw apiError;
      }
      return res.data;
    },
  });

  const usersQuery = useQuery({
    queryKey: queryKeys.ownerUsers(userId, pageSize, currentCursor),
    enabled: Boolean(userId) && !isRevoked && !authExpired,
    retry: false,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const capturedOwnerGen = getOwnerCapabilityGeneration();
      const res = await ownerApi.listUsers(
        { limit: pageSize, cursor: currentCursor },
        signal,
        capturedGen,
        capturedOwnerGen,
      );
      if (signal.aborted || res.aborted || revokedRef.current) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen) || !isOwnerCapabilityActive(capturedOwnerGen)) {
        throw new DOMException("Owner capability changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load registered accounts.");
        handleExpiryOnce(apiError, capturedGen);
        if (apiError.status === 403 || apiError.status === 404) {
          purgeAndLatchRevoked(apiError.status);
        }
        throw apiError;
      }
      return res.data;
    },
  });

  const handleRefresh = () => {
    revokedRef.current = false;
    setRevokedNotice(null);
    void overviewQuery.refetch();
    void usersQuery.refetch();
  };

  const handleNextPage = () => {
    const nextCursor = usersQuery.data?.nextCursor;
    if (!nextCursor) return;
    setCursorStack((prev) => [...prev, nextCursor]);
  };

  const handlePrevPage = () => {
    setCursorStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  if (isRevoked) {
    return <OwnerAccessUnavailable description={revokedNotice} />;
  }

  const overviewError = overviewQuery.error;
  const usersError = usersQuery.error;
  const isUnavailable =
    isServiceUnavailableError(overviewError) || isServiceUnavailableError(usersError);
  const isRateLimited = isRateLimitedError(overviewError) || isRateLimitedError(usersError);
  const rateLimitRetry =
    (overviewError instanceof ApiRequestError ? overviewError.retryAfterSeconds : undefined) ??
    (usersError instanceof ApiRequestError ? usersError.retryAfterSeconds : undefined);

  const overview = overviewQuery.data;
  const usersData = usersQuery.data;
  const users = usersData?.users ?? [];

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              Owner overview
            </h1>
            <Badge tone="neutral">Read-only</Badge>
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Aggregate account counts and a minimal registration directory.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={overviewQuery.isFetching || usersQuery.isFetching}
          onClick={handleRefresh}
        >
          Refresh
        </Button>
      </div>

      <Alert tone="info" title="Privacy boundary">
        This page displays only registered email addresses, email verification status, and
        registration dates. Saved links, personal notes, categories, tags, reminders, notifications,
        credentials, and AI outputs are never accessible here.
      </Alert>

      {isUnavailable ? (
        <Alert tone="warning" title="Service temporarily unavailable">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>
              The read-only owner database connection is temporarily unavailable. No data was
              modified.
            </p>
            <Button variant="secondary" size="sm" onClick={handleRefresh}>
              Retry
            </Button>
          </div>
        </Alert>
      ) : null}

      {isRateLimited ? (
        <Alert tone="warning" title="Too many requests">
          <p>
            Please wait{" "}
            {rateLimitRetry
              ? `${rateLimitRetry} second${rateLimitRetry === 1 ? "" : "s"}`
              : "a moment"}{" "}
            before refreshing again.
          </p>
        </Alert>
      ) : null}

      <section aria-labelledby="owner-metrics-heading">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="owner-metrics-heading" className="text-base font-semibold text-ink">
            Account summary
          </h2>
          {overview ? (
            <p className="text-xs text-ink-muted">Snapshot: {formatUtcTimestamp(overview.asOf)}</p>
          ) : null}
        </div>

        {overviewQuery.isLoading ? (
          <div
            role="status"
            aria-label="Loading account summary"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
          >
            {[0, 1, 2, 3, 4].map((idx) => (
              <div key={idx} className="rounded-xl border border-border bg-surface p-4">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-3 h-7 w-14" />
                <Skeleton className="mt-2 h-3 w-24" />
              </div>
            ))}
          </div>
        ) : overviewError && !isUnavailable && !isRateLimited ? (
          <Alert tone="error" title="Unable to load account summary">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>
                {overviewError instanceof Error
                  ? overviewError.message
                  : "Something went wrong while loading summary counts."}
              </p>
              <Button variant="secondary" size="sm" onClick={() => void overviewQuery.refetch()}>
                Retry
              </Button>
            </div>
          </Alert>
        ) : overview ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="Total accounts"
              value={overview.totalUsers}
              detail="Currently registered"
            />
            <StatCard
              label="Verified"
              value={overview.verifiedUsers}
              detail="Confirmed email address"
            />
            <StatCard
              label="Unverified"
              value={overview.unverifiedUsers}
              detail="Awaiting confirmation"
            />
            <StatCard
              label="Last 7 days"
              value={overview.newLast7Days}
              detail="Exact 168h rolling (UTC)"
            />
            <StatCard
              label="Last 30 days"
              value={overview.newLast30Days}
              detail="Exact 720h rolling (UTC)"
            />
          </div>
        ) : null}
      </section>

      <section aria-labelledby="owner-directory-heading" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="owner-directory-heading" className="text-base font-semibold text-ink">
            Registered accounts
          </h2>
          <p className="text-xs text-ink-muted">
            Page {pageNumber} · Newest first · Up to {pageSize} per page
          </p>
        </div>

        {usersQuery.isLoading ? (
          <div
            role="status"
            aria-label="Loading registered accounts"
            className="space-y-2 rounded-xl border border-border bg-surface p-4"
          >
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="flex items-center justify-between gap-4 py-2">
                <Skeleton className="h-4 w-48 max-w-[60%]" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            ))}
          </div>
        ) : usersError && !isUnavailable && !isRateLimited ? (
          <Alert tone="error" title="Unable to load registered accounts">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>
                {usersError instanceof Error
                  ? usersError.message
                  : "Something went wrong while loading the account directory."}
              </p>
              <Button variant="secondary" size="sm" onClick={() => void usersQuery.refetch()}>
                Retry
              </Button>
            </div>
          </Alert>
        ) : users.length === 0 ? (
          <EmptyState
            title="No registered accounts found"
            description="Accounts will appear here as users register."
          />
        ) : (
          <div className="min-w-0 overflow-hidden rounded-2xl border border-ink/20 bg-surface shadow-[3px_3px_0_0_rgba(33,25,21,0.07)]">
            {/* Desktop / tablet semantic table */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full table-fixed border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface-subtle text-xs font-semibold tracking-wide text-ink-secondary uppercase">
                    <th scope="col" className="w-[50%] px-4 py-3">
                      Email address
                    </th>
                    <th scope="col" className="w-[20%] px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="w-[30%] px-4 py-3">
                      Registered (UTC)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {users.map((entry) => (
                    <tr key={entry.id} className="align-top">
                      <td className="px-4 py-3 font-medium text-ink [overflow-wrap:anywhere]">
                        {entry.email}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={entry.emailVerified ? "success" : "warning"}>
                          {entry.emailVerified ? "Verified" : "Unverified"}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-ink-secondary tabular-nums">
                        {formatUtcTimestamp(entry.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked card list (fits cleanly at 320px width with zero horizontal scroll) */}
            <ul className="divide-y divide-border sm:hidden" aria-label="Registered accounts list">
              {users.map((entry) => (
                <li key={entry.id} className="min-w-0 space-y-2 p-4">
                  <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                    {entry.email}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge tone={entry.emailVerified ? "success" : "warning"}>
                      {entry.emailVerified ? "Verified" : "Unverified"}
                    </Badge>
                    <span className="text-xs text-ink-secondary tabular-nums">
                      {formatUtcTimestamp(entry.createdAt)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-ink-muted">
            Showing {users.length} account{users.length === 1 ? "" : "s"} on page {pageNumber}
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={pageNumber <= 1 || usersQuery.isFetching}
              onClick={handlePrevPage}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!usersData?.hasMore || !usersData?.nextCursor || usersQuery.isFetching}
              onClick={handleNextPage}
            >
              Next
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

/**
 * Fail-closed owner administration page.
 * Synchronously hides all owner metrics and directory entries whenever the active
 * account's server-confirmed `isOwner` capability is false or unavailable, cancels
 * active owner queries, purges all `[userId, "owner"]` cached pages, and remounts
 * cleanly so pagination state is always reset across capability/session transitions.
 */
export function OwnerDashboardPage() {
  const { account, sessionGeneration } = useAuth();
  const queryClient = useQueryClient();
  const userId = account?.user.id ?? "";
  const isOwner = account?.isOwner === true && isOwnerCapabilityActive();

  useEffect(() => {
    if (isOwner) return;
    setOwnerCapabilityActive(false);
    if (userId) {
      void queryClient.cancelQueries({ queryKey: queryKeys.owner(userId) });
      queryClient.removeQueries({ queryKey: queryKeys.owner(userId) });
    }
  }, [isOwner, queryClient, userId]);

  if (!userId || !isOwner) {
    return (
      <OwnerAccessUnavailable description="Your account does not currently have server-confirmed owner access to this page." />
    );
  }

  return (
    <OwnerDashboardContent
      key={`${userId}:${sessionGeneration}`}
      userId={userId}
      sessionGeneration={sessionGeneration}
    />
  );
}
