import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../../auth-hooks.js";
import { notificationsApi } from "../../lib/notifications-api.js";
import { queryKeys } from "../../lib/query-keys.js";
import { ApiRequestError, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { useQuickSaveBridge } from "../quick-save/quick-save-context.js";
import { Link } from "../../router.js";
import { useRouter } from "../../router-hooks.js";
import { Alert } from "../ui/Alert.js";
import { Button } from "../ui/Button.js";
import { buttonClassName } from "../ui/button-styles.js";
import {
  BrandMark,
  IconBell,
  IconBookmark,
  IconClock,
  IconClose,
  IconDevices,
  IconFolder,
  IconLayoutGrid,
  IconLogOut,
  IconMenu,
  IconPlus,
  IconShield,
  IconTag,
  IconUser,
} from "../ui/Icons.js";

function navItemClass(active: boolean): string {
  return `flex items-center gap-2.5 rounded-xl px-3 py-1.5 text-sm font-medium transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
    active
      ? "border border-ink bg-accent text-accent-ink shadow-[2px_2px_0_0_var(--color-ink)]"
      : "border border-transparent text-ink-secondary hover:bg-surface-subtle hover:text-ink"
  }`;
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    account,
    error: authError,
    sessionGeneration,
    isCurrentSession,
    retryCooldownSeconds,
    refresh,
    signOut,
  } = useAuth();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const { location, navigate } = useRouter();
  const { setOverlayOpen } = useQuickSaveBridge();
  const queryClient = useQueryClient();
  const [drawerOpenForPath, setDrawerOpenForPath] = useState<string | null>(null);
  const drawerOverlayTokenRef = useRef<symbol>(Symbol("app-shell-mobile-drawer"));
  const [signingOut, setSigningOut] = useState(false);
  const [retryingAuth, setRetryingAuth] = useState(false);
  const signingOutRef = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  const pathname = location.pathname;
  const drawerOpen = drawerOpenForPath === pathname;
  const userId = account?.user.id ?? "";
  const isDashboardActive = pathname === "/app/dashboard";
  const isLibraryActive = pathname === "/app" || pathname.startsWith("/app/resources/");
  const isRemindersActive = pathname === "/app/reminders";
  const isNotificationsActive = pathname === "/app/notifications";
  const isCategoriesActive = pathname === "/app/categories";
  const isTagsActive = pathname === "/app/tags";

  // Bounded unread badge poll (60s while tab is visible; paused while on /app/dashboard
  // because DashboardPage fetches unreadNotifications in the same snapshot and updates
  // this shared query key; preserves prior valid count on transient refresh failures).
  const unreadQuery = useQuery({
    queryKey: queryKeys.notificationUnreadCount(userId),
    enabled: Boolean(userId),
    refetchInterval: () => {
      if (isDashboardActive) return false;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
      return 60_000;
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: () => !isDashboardActive,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const res = await notificationsApi.unreadCount(signal);
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load unread notification count.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
  });
  const unreadCount = userId ? (unreadQuery.data?.unreadCount ?? 0) : 0;

  // Inform Quick Save explicitly when the in-root mobile drawer is open so
  // Quick Save becomes inert and excluded from keyboard/assistive-tech focus.
  useEffect(() => {
    const token = drawerOverlayTokenRef.current;
    setOverlayOpen(token, drawerOpen);
    return () => {
      setOverlayOpen(token, false);
    };
  }, [drawerOpen, setOverlayOpen]);

  // Close mobile drawer cleanly when viewport expands to desktop width.
  useEffect(() => {
    if (!drawerOpen || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setDrawerOpenForPath(null);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const opener = menuButtonRef.current;
    const timer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpenForPath(null);
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusables = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (
        event.shiftKey &&
        (document.activeElement === first || !drawerRef.current.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !drawerRef.current.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      if (opener && opener.isConnected && !opener.matches(":disabled")) {
        opener.focus();
      }
    };
  }, [drawerOpen]);

  const handleSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    void queryClient.cancelQueries();
    try {
      const result = await signOut();
      if (result.outcome === "stale") return;
      queryClient.clear();
      navigate("/sign-in", { replace: true, bypassDirty: true });
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  const renderNavContent = (onNavigate?: () => void) => (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="shrink-0 px-1">
        <Link
          to="/app/resources/new"
          onClick={onNavigate}
          className={buttonClassName({ variant: "primary", fullWidth: true })}
        >
          <IconPlus className="h-4 w-4" />
          <span>Save link</span>
        </Link>
      </div>

      <nav
        aria-label="Primary"
        className="sd-nav-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-1"
      >
        <div className="space-y-1">
          <p className="px-3 pb-1 text-xs font-semibold tracking-wider text-ink-muted uppercase">
            Workspace
          </p>
          <Link
            to="/app/dashboard"
            onClick={onNavigate}
            aria-current={isDashboardActive ? "page" : undefined}
            className={navItemClass(isDashboardActive)}
          >
            <IconLayoutGrid className="h-4 w-4 shrink-0" />
            <span>Dashboard</span>
          </Link>
          <Link
            to="/app"
            onClick={onNavigate}
            aria-current={isLibraryActive ? "page" : undefined}
            className={navItemClass(isLibraryActive)}
          >
            <IconBookmark className="h-4 w-4 shrink-0" />
            <span>Library</span>
          </Link>
          <Link
            to="/app/reminders"
            onClick={onNavigate}
            aria-current={isRemindersActive ? "page" : undefined}
            className={navItemClass(isRemindersActive)}
          >
            <IconClock className="h-4 w-4 shrink-0" />
            <span>Reminders</span>
          </Link>
          <Link
            to="/app/notifications"
            onClick={onNavigate}
            aria-current={isNotificationsActive ? "page" : undefined}
            className={navItemClass(isNotificationsActive)}
          >
            <IconBell className="h-4 w-4 shrink-0" />
            <span className="flex-1">Notifications</span>
            {unreadCount > 0 ? (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
                  isNotificationsActive ? "bg-surface text-ink" : "bg-brand-yellow text-ink"
                }`}
              >
                {unreadCount > 99 ? "99+" : unreadCount}
                <span className="sr-only"> unread</span>
              </span>
            ) : null}
          </Link>
          <span className="sr-only" aria-live="polite">
            {unreadCount > 0
              ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
              : ""}
          </span>
          <Link
            to="/app/categories"
            onClick={onNavigate}
            aria-current={isCategoriesActive ? "page" : undefined}
            className={navItemClass(isCategoriesActive)}
          >
            <IconFolder className="h-4 w-4 shrink-0" />
            <span>Categories</span>
          </Link>
          <Link
            to="/app/tags"
            onClick={onNavigate}
            aria-current={isTagsActive ? "page" : undefined}
            className={navItemClass(isTagsActive)}
          >
            <IconTag className="h-4 w-4 shrink-0" />
            <span>Tags</span>
          </Link>
        </div>

        <div className="space-y-1 border-t border-border pt-4">
          <p className="px-3 pb-1 text-xs font-semibold tracking-wider text-ink-muted uppercase">
            Account
          </p>
          <Link
            to="/settings"
            onClick={onNavigate}
            aria-current={pathname === "/settings" ? "page" : undefined}
            className={navItemClass(pathname === "/settings")}
          >
            <IconUser className="h-4 w-4 shrink-0" />
            <span>Account</span>
          </Link>
          <Link
            to="/settings/profile"
            onClick={onNavigate}
            aria-current={pathname === "/settings/profile" ? "page" : undefined}
            className={navItemClass(pathname === "/settings/profile")}
          >
            <IconUser className="h-4 w-4 shrink-0" />
            <span>Profile</span>
          </Link>
          <Link
            to="/settings/password"
            onClick={onNavigate}
            aria-current={pathname === "/settings/password" ? "page" : undefined}
            className={navItemClass(pathname === "/settings/password")}
          >
            <IconShield className="h-4 w-4 shrink-0" />
            <span>Password</span>
          </Link>
          <Link
            to="/settings/sessions"
            onClick={onNavigate}
            aria-current={pathname === "/settings/sessions" ? "page" : undefined}
            className={navItemClass(pathname === "/settings/sessions")}
          >
            <IconDevices className="h-4 w-4 shrink-0" />
            <span>Sessions</span>
          </Link>
        </div>

        {account?.isOwner === true ? (
          <div className="space-y-1 border-t border-border pt-4">
            <p className="px-3 pb-1 text-xs font-semibold tracking-wider text-ink-muted uppercase">
              Administration
            </p>
            <Link
              to="/app/owner"
              onClick={onNavigate}
              aria-current={pathname === "/app/owner" ? "page" : undefined}
              className={navItemClass(pathname === "/app/owner")}
            >
              <IconShield className="h-4 w-4 shrink-0" />
              <span>Owner</span>
            </Link>
          </div>
        ) : null}
      </nav>

      {account ? (
        <div className="shrink-0 border-t border-border px-2 pt-3">
          <div className="mb-2 flex min-w-0 items-center gap-2.5 px-1">
            <div
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-ink/25 bg-brand-yellow-soft text-xs font-bold text-ink"
            >
              {account.user.name.trim().charAt(0).toUpperCase() || "U"}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink">{account.user.name}</p>
              <p className="truncate text-xs text-ink-muted">{account.user.email}</p>
            </div>
          </div>
          <Button
            variant="ghost"
            fullWidth
            loading={signingOut}
            onClick={() => void handleSignOut()}
            className="justify-start px-3 text-ink-secondary"
          >
            <IconLogOut className="h-4 w-4 shrink-0" />
            <span>{signingOut ? "Signing out..." : "Sign out"}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );

  const handleRetryRevalidation = async () => {
    if (retryingAuth || retryCooldownSeconds > 0) return;
    setRetryingAuth(true);
    try {
      await refresh({ mode: "revalidate" });
    } finally {
      setRetryingAuth(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-bg text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-ink"
      >
        Skip to main content
      </a>

      {/* Desktop fixed left sidebar */}
      <aside
        inert={drawerOpen || undefined}
        className="hidden w-60 shrink-0 border-r-2 border-ink/15 bg-surface lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:px-3 lg:py-4"
      >
        <Link
          to="/app"
          className="mb-4 flex items-center gap-2.5 rounded-lg px-2 py-1 font-display text-lg font-bold tracking-tight text-ink transition-none"
        >
          <BrandMark className="h-7 w-7 shrink-0" />
          <span>{APP_DISPLAY_NAME}</span>
        </Link>
        {renderNavContent()}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile/tablet compact header */}
        <header
          inert={drawerOpen || undefined}
          className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b-2 border-ink/15 bg-surface px-4 py-3 lg:hidden"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Button
              ref={menuButtonRef}
              variant="ghost"
              size="icon"
              onClick={() => setDrawerOpenForPath(pathname)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
            >
              <IconMenu />
            </Button>
            <Link
              to="/app"
              className="flex min-w-0 items-center gap-2 rounded-lg font-display text-base font-bold tracking-tight text-ink transition-none"
            >
              <BrandMark className="h-6 w-6 shrink-0" />
              <span className="truncate">{APP_DISPLAY_NAME}</span>
            </Link>
          </div>
          <Link
            to="/app/resources/new"
            className={buttonClassName({ variant: "primary", size: "sm" })}
          >
            <IconPlus className="h-3.5 w-3.5" />
            <span>Save link</span>
          </Link>
        </header>

        {/* Mobile/tablet modal navigation drawer */}
        {drawerOpen ? (
          <div
            className="fixed inset-0 z-50 flex lg:hidden"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setDrawerOpenForPath(null);
            }}
          >
            <div className="fixed inset-0 bg-ink/45" aria-hidden="true" />
            <div
              id="mobile-nav-drawer"
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              className="relative z-10 flex h-[100dvh] w-72 max-w-[85vw] flex-col overflow-hidden border-r-2 border-ink bg-surface px-3 py-4 shadow-[6px_0_0_0_rgba(33,25,21,0.14)]"
            >
              <div className="mb-4 flex shrink-0 items-center justify-between px-2">
                <Link
                  to="/app"
                  onClick={() => setDrawerOpenForPath(null)}
                  className="flex items-center gap-2 rounded-lg font-display text-base font-bold tracking-tight text-ink transition-none"
                >
                  <BrandMark className="h-6 w-6 shrink-0" />
                  <span>{APP_DISPLAY_NAME}</span>
                </Link>
                <Button
                  ref={closeButtonRef}
                  variant="ghost"
                  size="icon"
                  onClick={() => setDrawerOpenForPath(null)}
                  aria-label="Close navigation menu"
                >
                  <IconClose />
                </Button>
              </div>
              {renderNavContent(() => setDrawerOpenForPath(null))}
            </div>
          </div>
        ) : null}

        <main
          id="main-content"
          tabIndex={-1}
          inert={drawerOpen || undefined}
          className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 focus:outline-none sm:px-6 sm:py-8 lg:px-8"
        >
          {authError ? (
            <Alert tone="warning" title="Session verification paused" className="mb-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p>{authError}</p>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={retryingAuth}
                  disabled={retryCooldownSeconds > 0}
                  onClick={() => void handleRetryRevalidation()}
                >
                  {retryingAuth
                    ? "Checking..."
                    : retryCooldownSeconds > 0
                      ? `Retry in ${retryCooldownSeconds}s`
                      : "Retry verification"}
                </Button>
              </div>
            </Alert>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
}
