import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import { useCallback, useEffect, type ReactNode } from "react";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { Layout } from "./components/Layout.js";
import { AppShell } from "./components/layout/AppShell.js";
import { buttonClassName } from "./components/ui/button-styles.js";
import { EmptyState } from "./components/ui/EmptyState.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { useToast } from "./components/ui/toast-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { useDirtyGuard } from "./lib/dirty-guard-hooks.js";
import { UserQueryProvider } from "./lib/query-client.js";
import { deriveClientSearchScope } from "./lib/search-params.js";
import {
  AccountOverviewPage,
  ChangePasswordPage,
  DeleteAccountPage,
  ProfileSettingsPage,
  SessionsPage,
} from "./pages/AccountPages.js";
import { DashboardPage } from "./pages/DashboardPage.js";
import { CategoriesPage, TagsPage } from "./pages/DictionaryPages.js";
import { EditResourcePage } from "./pages/EditResourcePage.js";
import { HomePage } from "./pages/HomePage.js";
import { LibraryPage } from "./pages/LibraryPage.js";
import { NotificationsPage } from "./pages/NotificationsPage.js";
import { OwnerDashboardPage } from "./pages/OwnerDashboardPage.js";
import { RemindersPage } from "./pages/RemindersPage.js";
import { UnsubscribePage } from "./pages/UnsubscribePage.js";
import {
  AccountDeletedPage,
  ForgotPasswordPage,
  RegisterPage,
  ResetPasswordPage,
  SignInPage,
  VerifyEmailPendingPage,
  VerifyEmailResultPage,
} from "./pages/PublicPages.js";
import { ResourceDetailPage } from "./pages/ResourceDetailPage.js";
import { SaveResourcePage } from "./pages/SaveResourcePage.js";
import { Link, RouterProvider } from "./router.js";
import { useRouter } from "./router-hooks.js";

function safeDecodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function ProtectedWorkspace({ children }: { children: ReactNode }) {
  const { status, account, sessionGeneration } = useAuth();
  const { location, navigate, setActiveSearchScope } = useRouter();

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
        <div
          role="status"
          aria-live="polite"
          className="py-16 text-center text-sm text-ink-secondary"
        >
          Verifying your session...
        </div>
      </Layout>
    );
  }

  if (status !== "authenticated" || !account) {
    return null;
  }

  const sessionKey = `${account.user.id}:${account.session.id}:${sessionGeneration}`;

  return (
    <UserQueryProvider
      sessionKey={sessionKey}
      userId={account.user.id}
      isOwner={account.isOwner === true}
    >
      <AppShell>{children}</AppShell>
    </UserQueryProvider>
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
        <Layout>
          <RegisterPage />
        </Layout>
      );
    case "/sign-in":
      return (
        <Layout>
          <SignInPage />
        </Layout>
      );
    case "/verify-email-pending":
      return (
        <Layout>
          <VerifyEmailPendingPage />
        </Layout>
      );
    case "/verify-email":
      return (
        <Layout>
          <VerifyEmailResultPage />
        </Layout>
      );
    case "/forgot-password":
      return (
        <Layout>
          <ForgotPasswordPage />
        </Layout>
      );
    case "/reset-password":
      return (
        <Layout>
          <ResetPasswordPage />
        </Layout>
      );
    case "/account-deleted":
      return (
        <Layout>
          <AccountDeletedPage />
        </Layout>
      );
    case "/app/dashboard":
      return (
        <ProtectedWorkspace>
          <DashboardPage />
        </ProtectedWorkspace>
      );
    case "/app/owner":
      return (
        <ProtectedWorkspace>
          <OwnerDashboardPage />
        </ProtectedWorkspace>
      );
    case "/app":
      return (
        <ProtectedWorkspace>
          <LibraryPage />
        </ProtectedWorkspace>
      );
    case "/unsubscribe":
      return (
        <Layout>
          <UnsubscribePage />
        </Layout>
      );
    case "/app/notifications":
      return (
        <ProtectedWorkspace>
          <NotificationsPage />
        </ProtectedWorkspace>
      );
    case "/app/reminders":
      return (
        <ProtectedWorkspace>
          <RemindersPage />
        </ProtectedWorkspace>
      );
    case "/app/resources/new":
      return (
        <ProtectedWorkspace>
          <SaveResourcePage />
        </ProtectedWorkspace>
      );
    case "/app/categories":
      return (
        <ProtectedWorkspace>
          <CategoriesPage />
        </ProtectedWorkspace>
      );
    case "/app/tags":
      return (
        <ProtectedWorkspace>
          <TagsPage />
        </ProtectedWorkspace>
      );
    case "/settings":
      return (
        <ProtectedWorkspace>
          <AccountOverviewPage />
        </ProtectedWorkspace>
      );
    case "/settings/profile":
      return (
        <ProtectedWorkspace>
          <ProfileSettingsPage />
        </ProtectedWorkspace>
      );
    case "/settings/password":
      return (
        <ProtectedWorkspace>
          <ChangePasswordPage />
        </ProtectedWorkspace>
      );
    case "/settings/sessions":
      return (
        <ProtectedWorkspace>
          <SessionsPage />
        </ProtectedWorkspace>
      );
    case "/settings/delete-account":
      return (
        <ProtectedWorkspace>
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
      <ProtectedWorkspace>
        <EditResourcePage resourceId={decoded ?? ""} />
      </ProtectedWorkspace>
    );
  }

  const detailMatch = /^\/app\/resources\/([^/]+)$/.exec(pathname);
  if (detailMatch) {
    const decoded = safeDecodePathSegment(detailMatch[1]!);
    return (
      <ProtectedWorkspace>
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

function SessionBoundary({ children }: { children: ReactNode }) {
  const { clearAll } = useToast();
  const { clearPending } = useDirtyGuard();

  const handleTransition = useCallback(() => {
    clearAll();
    clearPending();
  }, [clearAll, clearPending]);

  return <AuthProvider onSessionTransition={handleTransition}>{children}</AuthProvider>;
}

export function App() {
  return (
    <ErrorBoundary>
      <DirtyGuardProvider>
        <RouterProvider>
          <ToastProvider>
            <SessionBoundary>
              <AppRoutes />
            </SessionBoundary>
          </ToastProvider>
        </RouterProvider>
      </DirtyGuardProvider>
    </ErrorBoundary>
  );
}
