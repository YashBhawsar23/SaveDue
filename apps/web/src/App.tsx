import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { Layout } from "./components/Layout.js";
import { PwaUpdateBanner } from "./components/pwa/PwaUpdateBanner.js";
import {
  QuickSaveBridgeContext,
  hasActiveModalDialog,
  isQuickSaveAutoOpenEligible,
  isQuickSaveSuppressedRoute,
  useQuickSaveBridge,
  type QuickSaveCacheInvalidator,
} from "./components/quick-save/quick-save-context.js";
import {
  RouteBoundary,
  RouteContentFocus,
  RouteLoadingFallback,
} from "./components/RouteBoundary.js";
import { buttonClassName } from "./components/ui/button-styles.js";
import { EmptyState } from "./components/ui/EmptyState.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { useToast } from "./components/ui/toast-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { useDirtyGuard } from "./lib/dirty-guard-hooks.js";
import { deriveClientSearchScope } from "./lib/search-params.js";
import { HomePage } from "./pages/HomePage.js";
import { Link, RouterProvider } from "./router.js";
import { useRouter } from "./router-hooks.js";

// Keep HomePage eager for zero-hop instant `/` rendering; lazily split all
// authentication, unsubscribe, workspace shell (`@tanstack/react-query`),
// authenticated pages, and strictly isolate owner administration code.
const loadPublicPages = () => import("./pages/PublicPages.js");
const RegisterPage = lazy(() => loadPublicPages().then((m) => ({ default: m.RegisterPage })));
const SignInPage = lazy(() => loadPublicPages().then((m) => ({ default: m.SignInPage })));
const VerifyEmailPendingPage = lazy(() =>
  loadPublicPages().then((m) => ({ default: m.VerifyEmailPendingPage })),
);
const VerifyEmailResultPage = lazy(() =>
  loadPublicPages().then((m) => ({ default: m.VerifyEmailResultPage })),
);
const ForgotPasswordPage = lazy(() =>
  loadPublicPages().then((m) => ({ default: m.ForgotPasswordPage })),
);
const ResetPasswordPage = lazy(() =>
  loadPublicPages().then((m) => ({ default: m.ResetPasswordPage })),
);
const AccountDeletedPage = lazy(() =>
  loadPublicPages().then((m) => ({ default: m.AccountDeletedPage })),
);
const UnsubscribePage = lazy(() =>
  import("./pages/UnsubscribePage.js").then((m) => ({ default: m.UnsubscribePage })),
);
const loadLegalPages = () => import("./pages/LegalPages.js");
const PrivacyPage = lazy(() => loadLegalPages().then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => loadLegalPages().then((m) => ({ default: m.TermsPage })));
const ContactPage = lazy(() => loadLegalPages().then((m) => ({ default: m.ContactPage })));

const loadProtectedShell = () => import("./components/layout/ProtectedShell.js");
const ProtectedShell = lazy(loadProtectedShell);
const loadDashboardPage = () => import("./pages/DashboardPage.js");
const DashboardPage = lazy(() => loadDashboardPage().then((m) => ({ default: m.DashboardPage })));
const loadLibraryPage = () => import("./pages/LibraryPage.js");
const LibraryPage = lazy(() => loadLibraryPage().then((m) => ({ default: m.LibraryPage })));
const loadResourceDetailPage = () => import("./pages/ResourceDetailPage.js");
const ResourceDetailPage = lazy(() =>
  loadResourceDetailPage().then((m) => ({ default: m.ResourceDetailPage })),
);
const loadSaveResourcePage = () => import("./pages/SaveResourcePage.js");
const SaveResourcePage = lazy(() =>
  loadSaveResourcePage().then((m) => ({ default: m.SaveResourcePage })),
);
const loadEditResourcePage = () => import("./pages/EditResourcePage.js");
const EditResourcePage = lazy(() =>
  loadEditResourcePage().then((m) => ({ default: m.EditResourcePage })),
);
const loadRemindersPage = () => import("./pages/RemindersPage.js");
const RemindersPage = lazy(() => loadRemindersPage().then((m) => ({ default: m.RemindersPage })));
const loadNotificationsPage = () => import("./pages/NotificationsPage.js");
const NotificationsPage = lazy(() =>
  loadNotificationsPage().then((m) => ({ default: m.NotificationsPage })),
);
const loadDictionaryPages = () => import("./pages/DictionaryPages.js");
const CategoriesPage = lazy(() =>
  loadDictionaryPages().then((m) => ({ default: m.CategoriesPage })),
);
const TagsPage = lazy(() => loadDictionaryPages().then((m) => ({ default: m.TagsPage })));
const loadAccountPages = () => import("./pages/AccountPages.js");
const AccountOverviewPage = lazy(() =>
  loadAccountPages().then((m) => ({ default: m.AccountOverviewPage })),
);
const ProfileSettingsPage = lazy(() =>
  loadAccountPages().then((m) => ({ default: m.ProfileSettingsPage })),
);
const ChangePasswordPage = lazy(() =>
  loadAccountPages().then((m) => ({ default: m.ChangePasswordPage })),
);
const SessionsPage = lazy(() => loadAccountPages().then((m) => ({ default: m.SessionsPage })));
const DeleteAccountPage = lazy(() =>
  loadAccountPages().then((m) => ({ default: m.DeleteAccountPage })),
);
const loadOwnerDashboardPage = () => import("./pages/OwnerDashboardPage.js");
const OwnerDashboardPage = lazy(() =>
  loadOwnerDashboardPage().then((m) => ({ default: m.OwnerDashboardPage })),
);
const loadQuickSavePanel = () => import("./components/quick-save/QuickSavePanel.js");
const QuickSavePanel = lazy(loadQuickSavePanel);

function safeDecodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function LazyPublicRoute({
  pathname,
  minHeightClass = "min-h-[360px]",
  children,
}: {
  pathname: string;
  minHeightClass?: string;
  children: ReactNode;
}) {
  return (
    <Layout>
      <RouteBoundary resetKey={pathname}>
        <Suspense fallback={<RouteLoadingFallback minHeightClass={minHeightClass} />}>
          <RouteContentFocus pathname={pathname}>{children}</RouteContentFocus>
        </Suspense>
      </RouteBoundary>
    </Layout>
  );
}

export function ProtectedWorkspace({
  preload,
  children,
}: {
  preload?: () => Promise<unknown>;
  children: ReactNode;
}) {
  const { status, account, sessionGeneration } = useAuth();
  const { location, navigate, setActiveSearchScope } = useRouter();

  // Trigger shell + active route chunk downloads in parallel once authenticated
  // (eliminating the sequential ProtectedShell -> Page dynamic-import waterfall).
  // Attach rejection handlers so speculative preload failures (e.g. interrupted
  // navigation or offline blip) never surface as unhandled promise rejections;
  // genuine active-route import errors still propagate to RouteBoundary via React.lazy.
  useEffect(() => {
    if (status === "authenticated" && account) {
      void loadProtectedShell().catch(() => {});
      if (preload) {
        void preload().catch(() => {});
      }
    }
  }, [status, account, preload]);

  const currentSearchScope =
    status === "authenticated" && account
      ? deriveClientSearchScope(account.user.id, account.session.id)
      : null;

  useEffect(() => {
    setActiveSearchScope(currentSearchScope);
    return () => {
      setActiveSearchScope(null);
    };
  }, [currentSearchScope, setActiveSearchScope]);

  useEffect(() => {
    if (status === "unauthenticated") {
      // Never propagate private Library search/filter query strings into sign-in return URLs.
      const returnPath = location.pathname === "/app" ? "/app" : location.pathname;
      const returnTo = encodeURIComponent(returnPath);
      navigate(`/sign-in?returnTo=${returnTo}`, {
        replace: true,
        bypassDirty: true,
        searchScope: null,
      });
    }
  }, [status, location.pathname, navigate]);

  if (status === "loading") {
    return (
      <Layout>
        <RouteLoadingFallback label="Verifying your session..." />
      </Layout>
    );
  }

  if (status !== "authenticated" || !account) {
    return null;
  }

  const sessionKey = `${account.user.id}:${account.session.id}:${sessionGeneration}`;

  return (
    <RouteBoundary resetKey={location.pathname}>
      <Suspense
        fallback={
          <Layout>
            <RouteLoadingFallback label="Loading workspace..." />
          </Layout>
        }
      >
        <ProtectedShell
          sessionKey={sessionKey}
          userId={account.user.id}
          isOwner={account.isOwner === true}
        >
          <RouteBoundary resetKey={location.pathname}>
            <Suspense fallback={<RouteLoadingFallback />}>
              <RouteContentFocus pathname={location.pathname}>{children}</RouteContentFocus>
            </Suspense>
          </RouteBoundary>
        </ProtectedShell>
      </Suspense>
    </RouteBoundary>
  );
}

function getPageTitle(pathname: string): string {
  if (pathname === "/") return `${APP_DISPLAY_NAME} — Save What Matters. Revisit When It Counts.`;
  if (pathname === "/register") return `Create account · ${APP_DISPLAY_NAME}`;
  if (pathname === "/sign-in") return `Sign in · ${APP_DISPLAY_NAME}`;
  if (pathname === "/forgot-password") return `Reset password · ${APP_DISPLAY_NAME}`;
  if (pathname === "/reset-password") return `Choose new password · ${APP_DISPLAY_NAME}`;
  if (pathname === "/verify-email-pending" || pathname === "/verify-email") {
    return `Verify email · ${APP_DISPLAY_NAME}`;
  }
  if (pathname === "/account-deleted") return `Account deleted · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/dashboard") return `Dashboard · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/owner") return `Owner overview · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app") return `Library · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/reminders") return `Reminders · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/notifications") return `Notifications · ${APP_DISPLAY_NAME}`;
  if (pathname === "/unsubscribe") return `Unsubscribe · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/resources/new") return `Save link · ${APP_DISPLAY_NAME}`;
  if (/^\/app\/resources\/[^/]+\/edit$/.test(pathname)) return `Edit link · ${APP_DISPLAY_NAME}`;
  if (/^\/app\/resources\/[^/]+$/.test(pathname)) return `Saved link · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/categories") return `Categories · ${APP_DISPLAY_NAME}`;
  if (pathname === "/app/tags") return `Tags · ${APP_DISPLAY_NAME}`;
  if (pathname === "/settings") return `Account · ${APP_DISPLAY_NAME}`;
  if (pathname === "/settings/profile") return `Profile · ${APP_DISPLAY_NAME}`;
  if (pathname === "/settings/password") return `Password · ${APP_DISPLAY_NAME}`;
  if (pathname === "/settings/sessions") return `Sessions · ${APP_DISPLAY_NAME}`;
  if (pathname === "/privacy") return `Privacy Policy · ${APP_DISPLAY_NAME}`;
  if (pathname === "/terms") return `Terms of Use · ${APP_DISPLAY_NAME}`;
  if (pathname === "/contact") return `Contact · ${APP_DISPLAY_NAME}`;
  if (pathname === "/settings/delete-account") return `Delete account · ${APP_DISPLAY_NAME}`;
  return `Not found · ${APP_DISPLAY_NAME}`;
}

function AppRoutes() {
  const { location } = useRouter();
  const { status } = useAuth();
  const pathname = location.pathname;

  useEffect(() => {
    document.title = getPageTitle(pathname);
  }, [pathname]);

  switch (pathname) {
    case "/":
      return <HomePage />;
    case "/register":
      return (
        <LazyPublicRoute pathname={pathname} minHeightClass="min-h-[580px]">
          <RegisterPage />
        </LazyPublicRoute>
      );
    case "/sign-in":
      return (
        <LazyPublicRoute pathname={pathname} minHeightClass="min-h-[520px]">
          <SignInPage />
        </LazyPublicRoute>
      );
    case "/verify-email-pending":
      return (
        <LazyPublicRoute pathname={pathname}>
          <VerifyEmailPendingPage />
        </LazyPublicRoute>
      );
    case "/verify-email":
      return (
        <LazyPublicRoute pathname={pathname}>
          <VerifyEmailResultPage />
        </LazyPublicRoute>
      );
    case "/forgot-password":
      return (
        <LazyPublicRoute pathname={pathname}>
          <ForgotPasswordPage />
        </LazyPublicRoute>
      );
    case "/reset-password":
      return (
        <LazyPublicRoute pathname={pathname}>
          <ResetPasswordPage />
        </LazyPublicRoute>
      );
    case "/account-deleted":
      return (
        <LazyPublicRoute pathname={pathname}>
          <AccountDeletedPage />
        </LazyPublicRoute>
      );
    case "/privacy":
      return (
        <LazyPublicRoute pathname={pathname} minHeightClass="min-h-[520px]">
          <PrivacyPage />
        </LazyPublicRoute>
      );
    case "/terms":
      return (
        <LazyPublicRoute pathname={pathname} minHeightClass="min-h-[460px]">
          <TermsPage />
        </LazyPublicRoute>
      );
    case "/contact":
      return (
        <LazyPublicRoute pathname={pathname} minHeightClass="min-h-[360px]">
          <ContactPage />
        </LazyPublicRoute>
      );
    case "/app/dashboard":
      return (
        <ProtectedWorkspace preload={loadDashboardPage}>
          <DashboardPage />
        </ProtectedWorkspace>
      );
    case "/app/owner":
      return (
        <ProtectedWorkspace preload={loadOwnerDashboardPage}>
          <OwnerDashboardPage />
        </ProtectedWorkspace>
      );
    case "/app":
      return (
        <ProtectedWorkspace preload={loadLibraryPage}>
          <LibraryPage />
        </ProtectedWorkspace>
      );
    case "/unsubscribe":
      return (
        <LazyPublicRoute pathname={pathname}>
          <UnsubscribePage />
        </LazyPublicRoute>
      );
    case "/app/notifications":
      return (
        <ProtectedWorkspace preload={loadNotificationsPage}>
          <NotificationsPage />
        </ProtectedWorkspace>
      );
    case "/app/reminders":
      return (
        <ProtectedWorkspace preload={loadRemindersPage}>
          <RemindersPage />
        </ProtectedWorkspace>
      );
    case "/app/resources/new":
      return (
        <ProtectedWorkspace preload={loadSaveResourcePage}>
          <SaveResourcePage />
        </ProtectedWorkspace>
      );
    case "/app/categories":
      return (
        <ProtectedWorkspace preload={loadDictionaryPages}>
          <CategoriesPage />
        </ProtectedWorkspace>
      );
    case "/app/tags":
      return (
        <ProtectedWorkspace preload={loadDictionaryPages}>
          <TagsPage />
        </ProtectedWorkspace>
      );
    case "/settings":
      return (
        <ProtectedWorkspace preload={loadAccountPages}>
          <AccountOverviewPage />
        </ProtectedWorkspace>
      );
    case "/settings/profile":
      return (
        <ProtectedWorkspace preload={loadAccountPages}>
          <ProfileSettingsPage />
        </ProtectedWorkspace>
      );
    case "/settings/password":
      return (
        <ProtectedWorkspace preload={loadAccountPages}>
          <ChangePasswordPage />
        </ProtectedWorkspace>
      );
    case "/settings/sessions":
      return (
        <ProtectedWorkspace preload={loadAccountPages}>
          <SessionsPage />
        </ProtectedWorkspace>
      );
    case "/settings/delete-account":
      return (
        <ProtectedWorkspace preload={loadAccountPages}>
          <DeleteAccountPage />
        </ProtectedWorkspace>
      );
    default:
      break;
  }

  const editMatch = /^\/app\/resources\/([^/]+)\/edit$/.exec(pathname);
  if (editMatch) {
    const decoded = safeDecodePathSegment(editMatch[1]!);
    return (
      <ProtectedWorkspace preload={loadEditResourcePage}>
        <EditResourcePage resourceId={decoded ?? ""} />
      </ProtectedWorkspace>
    );
  }

  const detailMatch = /^\/app\/resources\/([^/]+)$/.exec(pathname);
  if (detailMatch) {
    const decoded = safeDecodePathSegment(detailMatch[1]!);
    return (
      <ProtectedWorkspace preload={loadResourceDetailPage}>
        <ResourceDetailPage resourceId={decoded ?? ""} />
      </ProtectedWorkspace>
    );
  }

  const notFound = (
    <div className="mx-auto max-w-md">
      <EmptyState
        title="Page not found"
        description="The page you requested does not exist."
        action={
          <Link
            to={status === "authenticated" ? "/app/dashboard" : "/"}
            className={buttonClassName({ variant: "primary" })}
          >
            {status === "authenticated" ? "Go to Dashboard" : "Return home"}
          </Link>
        }
      />
    </div>
  );

  return status === "authenticated" ? (
    <ProtectedWorkspace>{notFound}</ProtectedWorkspace>
  ) : (
    <Layout>{notFound}</Layout>
  );
}

interface QuickSaveHostState {
  decided: boolean;
  expanded: boolean;
  lastPathname: string;
  lastSessionKey: string | null;
  hasBeenVisible: boolean;
}

/**
 * Document-lifecycle controller for the floating Quick Save panel.
 * - Opens automatically at most once per qualifying full document load when already authenticated.
 * - Never auto-reopens on SPA navigation, Back/Forward, search/filter changes, rerenders,
 *   session revalidation, tab focus, React StrictMode remounts, or fresh sign-in.
 * - Never persists dismissal flags or drafts in browser storage.
 */
function QuickSaveHost() {
  const { status, account, sessionGeneration } = useAuth();
  const { location } = useRouter();
  const { overlayOpen } = useQuickSaveBridge();
  const pathname = location.pathname;

  const sessionKey =
    status === "authenticated" && account
      ? `${account.user.id}:${account.session.id}:${sessionGeneration}`
      : null;
  const suppressed = isQuickSaveSuppressedRoute(pathname);
  const shouldMount = status === "authenticated" && account !== null && sessionKey !== null;

  const [ui, setUi] = useState<QuickSaveHostState>(() => ({
    decided: false,
    expanded: false,
    lastPathname: pathname,
    lastSessionKey: null,
    hasBeenVisible: false,
  }));

  if (status !== "loading") {
    if (!ui.decided) {
      const autoOpen =
        shouldMount && isQuickSaveAutoOpenEligible(pathname) && !hasActiveModalDialog();
      setUi({
        decided: true,
        expanded: autoOpen,
        lastPathname: pathname,
        lastSessionKey: sessionKey,
        hasBeenVisible: shouldMount && !suppressed,
      });
    } else {
      const sessionChanged = ui.lastSessionKey !== sessionKey;
      const pathnameChanged = ui.lastPathname !== pathname;
      const nextExpanded = !shouldMount || sessionChanged || pathnameChanged ? false : ui.expanded;
      const nextVisible = shouldMount ? ui.hasBeenVisible || !suppressed : false;
      if (
        sessionChanged ||
        pathnameChanged ||
        nextExpanded !== ui.expanded ||
        nextVisible !== ui.hasBeenVisible
      ) {
        setUi({
          decided: true,
          expanded: nextExpanded,
          lastPathname: pathname,
          lastSessionKey: sessionKey,
          hasBeenVisible: nextVisible,
        });
      }
    }
  }

  const handleExpand = useCallback(() => {
    setUi((prev) => ({ ...prev, expanded: true }));
  }, []);
  const handleCollapse = useCallback(() => {
    setUi((prev) => ({ ...prev, expanded: false }));
  }, []);

  if (!shouldMount || (!ui.hasBeenVisible && suppressed)) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <QuickSavePanel
        key={sessionKey}
        userId={account.user.id}
        accountTimezone={account.preferences.timezone || "UTC"}
        expanded={ui.expanded}
        hidden={suppressed}
        overlayOpen={overlayOpen}
        onExpand={handleExpand}
        onCollapse={handleCollapse}
      />
    </Suspense>
  );
}

function QuickSaveBridgeProvider({ children }: { children: ReactNode }) {
  const activeRef = useRef<{ token: symbol; fn: QuickSaveCacheInvalidator } | null>(null);
  const overlayTokensRef = useRef<Set<symbol>>(new Set());
  const [overlayOpen, setOverlayOpenState] = useState(false);

  const registerCacheInvalidator = useCallback((token: symbol, fn: QuickSaveCacheInvalidator) => {
    activeRef.current = { token, fn };
  }, []);

  const unregisterCacheInvalidator = useCallback((token: symbol) => {
    if (activeRef.current?.token === token) {
      activeRef.current = null;
    }
  }, []);

  const setOverlayOpen = useCallback((token: symbol, open: boolean) => {
    const tokens = overlayTokensRef.current;
    const prevSize = tokens.size;
    if (open) {
      tokens.add(token);
    } else {
      tokens.delete(token);
    }
    if (prevSize > 0 !== tokens.size > 0) {
      setOverlayOpenState(tokens.size > 0);
    }
  }, []);

  const notifyResourceCreated = useCallback(
    async (
      created: Parameters<QuickSaveCacheInvalidator>[0],
      userId: string,
      capturedGen: number,
    ): Promise<void> => {
      const active = activeRef.current;
      if (!active) return;
      await active.fn(created, userId, capturedGen);
    },
    [],
  );

  const value = useMemo(
    () => ({
      registerCacheInvalidator,
      unregisterCacheInvalidator,
      notifyResourceCreated,
      setOverlayOpen,
      overlayOpen,
    }),
    [
      registerCacheInvalidator,
      unregisterCacheInvalidator,
      notifyResourceCreated,
      setOverlayOpen,
      overlayOpen,
    ],
  );

  return (
    <QuickSaveBridgeContext.Provider value={value}>{children}</QuickSaveBridgeContext.Provider>
  );
}

function SessionBoundary({ children }: { children: ReactNode }) {
  const { clearAll } = useToast();
  const { clearPending } = useDirtyGuard();

  const handleTransition = useCallback(() => {
    clearAll();
    clearPending();
  }, [clearAll, clearPending]);

  return (
    <AuthProvider onSessionTransition={handleTransition}>
      <QuickSaveBridgeProvider>
        {children}
        <QuickSaveHost />
      </QuickSaveBridgeProvider>
    </AuthProvider>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <DirtyGuardProvider>
        <RouterProvider>
          <ToastProvider>
            <SessionBoundary>
              <PwaUpdateBanner />
              <AppRoutes />
            </SessionBoundary>
          </ToastProvider>
        </RouterProvider>
      </DirtyGuardProvider>
    </ErrorBoundary>
  );
}
