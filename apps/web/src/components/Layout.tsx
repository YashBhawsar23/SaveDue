import { APP_WORKING_NAME } from "@saved-resources/shared/constants";
import type { ReactNode } from "react";
import { useAuth } from "../auth-hooks.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";

export function Layout({ children }: { children: ReactNode }) {
  const { status, account } = useAuth();
  const { location } = useRouter();

  const navLinkClass = (path: string) =>
    `rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
      location.pathname === path
        ? "bg-slate-900 text-white"
        : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
    }`;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-20 focus:rounded-md focus:bg-slate-900 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-2 focus:outline-offset-2 focus:outline-slate-900"
      >
        Skip to main content
      </a>

      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <Link
              to={status === "authenticated" ? "/app" : "/"}
              className="rounded text-base font-semibold tracking-tight text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            >
              {APP_WORKING_NAME}
            </Link>
            <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
              Working title
            </span>
          </div>

          <nav aria-label="Primary" className="flex flex-wrap items-center gap-1.5">
            {status === "authenticated" && account ? (
              <>
                <Link to="/app" className={navLinkClass("/app")}>
                  Account
                </Link>
                <Link to="/settings/profile" className={navLinkClass("/settings/profile")}>
                  Profile
                </Link>
                <Link to="/settings/password" className={navLinkClass("/settings/password")}>
                  Password
                </Link>
                <Link to="/settings/sessions" className={navLinkClass("/settings/sessions")}>
                  Sessions
                </Link>
              </>
            ) : (
              <>
                <Link to="/sign-in" className={navLinkClass("/sign-in")}>
                  Sign in
                </Link>
                <Link to="/register" className={navLinkClass("/register")}>
                  Create account
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 focus:outline-none sm:px-6 sm:py-12"
      >
        {children}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-slate-600 sm:px-6">
          <span>
            Temporary identifier: <code className="font-mono">saved-resources</code> · Stage 03
            Account Foundation
          </span>
          <span>Final product name remains undecided.</span>
        </div>
      </footer>
    </div>
  );
}
