import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import type { ReactNode } from "react";
import { useAuth } from "../auth-hooks.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";
import { BrandMark } from "./ui/Icons.js";

export function Layout({ children }: { children: ReactNode }) {
  const { status, account } = useAuth();
  const { location } = useRouter();

  const navLinkClass = (path: string, emphasis = false) => {
    const active = location.pathname === path;
    if (active) {
      return "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium whitespace-nowrap text-accent-ink transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
    }
    if (emphasis) {
      return "rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-medium whitespace-nowrap text-ink hover:bg-surface-subtle transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
    }
    return "rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap text-ink-secondary hover:bg-surface-subtle hover:text-ink transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
  };

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-ink"
      >
        Skip to main content
      </a>

      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <Link
            to={status === "authenticated" ? "/app" : "/"}
            className="flex items-center gap-2.5 rounded-lg text-base font-semibold tracking-tight text-ink transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <BrandMark className="h-7 w-7 shrink-0" />
            <span>{APP_DISPLAY_NAME}</span>
          </Link>

          <nav aria-label="Primary" className="flex flex-wrap items-center gap-1.5">
            {status === "authenticated" && account ? (
              <>
                <Link to="/app" className={navLinkClass("/app", true)}>
                  Open Library
                </Link>
                <Link to="/settings" className={navLinkClass("/settings")}>
                  Account
                </Link>
              </>
            ) : (
              <>
                <Link to="/sign-in" className={navLinkClass("/sign-in")}>
                  Sign in
                </Link>
                <Link to="/register" className={navLinkClass("/register", true)}>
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
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 focus:outline-none sm:px-6 sm:py-14"
      >
        {children}
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-ink-muted sm:px-6">
          <span className="font-medium text-ink-secondary">{APP_DISPLAY_NAME}</span>
          <span>Save links now. Revisit them with context later.</span>
        </div>
      </footer>
    </div>
  );
}
