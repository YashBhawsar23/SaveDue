/* eslint-disable react-refresh/only-export-components */
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { Layout } from "./components/Layout.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { ExtensionGuidePage } from "./pages/ExtensionGuidePage.js";
import { HomePage } from "./pages/HomePage.js";
import { RouterContext, type RouterContextValue } from "./router-hooks.js";

const STATIC_UNAUTH: AuthContextValue = {
  status: "unauthenticated",
  account: null,
  error: null,
  sessionGeneration: 0,
  isCurrentSession: () => false,
  signOutWarning: null,
  clearSignOutWarning: () => {},
  retryCooldownSeconds: 0,
  refresh: async () => null,
  clearAccount: () => {},
  setAccount: () => {},
  signOut: async () => ({ outcome: "already_invalid" }),
  handleContextMismatch: () => {},
};

function StaticProviders({ pathname, children }: { pathname: string; children: ReactNode }) {
  const routerValue: RouterContextValue = {
    location: { pathname, search: "", hash: "", historyScope: null },
    navigate: () => {},
    setActiveSearchScope: () => {},
  };
  return (
    <DirtyGuardProvider>
      <RouterContext.Provider value={routerValue}>
        <AuthContext.Provider value={STATIC_UNAUTH}>{children}</AuthContext.Provider>
      </RouterContext.Provider>
    </DirtyGuardProvider>
  );
}

/**
 * Renders approved public indexable pages to semantic HTML at build time
 * using the exact production React components (zero duplication, zero cloaking,
 * zero authenticated user data).
 */
export function renderPublicRouteHtml(pathname: "/" | "/extension"): string {
  if (pathname === "/") {
    return renderToString(
      <StaticProviders pathname="/">
        <HomePage />
      </StaticProviders>,
    );
  }
  return renderToString(
    <StaticProviders pathname="/extension">
      <Layout>
        <ExtensionGuidePage />
      </Layout>
    </StaticProviders>,
  );
}
