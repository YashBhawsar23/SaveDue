import { useEffect, type ReactNode } from "react";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { Layout } from "./components/Layout.js";
import {
  AuthenticatedLandingPage,
  ChangePasswordPage,
  DeleteAccountPage,
  ProfileSettingsPage,
  SessionsPage,
} from "./pages/AccountPages.js";
import {
  AccountDeletedPage,
  ForgotPasswordPage,
  HomePage,
  RegisterPage,
  ResetPasswordPage,
  SignInPage,
  VerifyEmailPendingPage,
  VerifyEmailResultPage,
} from "./pages/PublicPages.js";
import { Link, RouterProvider } from "./router.js";
import { useRouter } from "./router-hooks.js";

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const { location, navigate } = useRouter();

  useEffect(() => {
    if (status === "unauthenticated") {
      const returnTo = encodeURIComponent(`${location.pathname}${location.search}`);
      navigate(`/sign-in?returnTo=${returnTo}`, { replace: true });
    }
  }, [status, location.pathname, location.search, navigate]);

  if (status === "loading") {
    return (
      <div role="status" aria-live="polite" className="py-12 text-center text-sm text-slate-600">
        Verifying your session...
      </div>
    );
  }

  if (status !== "authenticated") {
    return null;
  }

  return <>{children}</>;
}

function AppRoutes() {
  const { location } = useRouter();

  switch (location.pathname) {
    case "/":
      return <HomePage />;
    case "/register":
      return <RegisterPage />;
    case "/sign-in":
      return <SignInPage />;
    case "/verify-email-pending":
      return <VerifyEmailPendingPage />;
    case "/verify-email":
      return <VerifyEmailResultPage />;
    case "/forgot-password":
      return <ForgotPasswordPage />;
    case "/reset-password":
      return <ResetPasswordPage />;
    case "/account-deleted":
      return <AccountDeletedPage />;
    case "/app":
      return (
        <ProtectedRoute>
          <AuthenticatedLandingPage />
        </ProtectedRoute>
      );
    case "/settings/profile":
      return (
        <ProtectedRoute>
          <ProfileSettingsPage />
        </ProtectedRoute>
      );
    case "/settings/password":
      return (
        <ProtectedRoute>
          <ChangePasswordPage />
        </ProtectedRoute>
      );
    case "/settings/sessions":
      return (
        <ProtectedRoute>
          <SessionsPage />
        </ProtectedRoute>
      );
    case "/settings/delete-account":
      return (
        <ProtectedRoute>
          <DeleteAccountPage />
        </ProtectedRoute>
      );
    default:
      return (
        <section className="mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6 text-center">
          <h1 className="text-xl font-semibold text-slate-900">Page not found</h1>
          <p className="mt-2 text-sm text-slate-600">The page you requested does not exist.</p>
          <div className="mt-5">
            <Link
              to="/"
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Return home
            </Link>
          </div>
        </section>
      );
  }
}

export function App() {
  return (
    <RouterProvider>
      <AuthProvider>
        <Layout>
          <AppRoutes />
        </Layout>
      </AuthProvider>
    </RouterProvider>
  );
}
