import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import type { ReactNode } from "react";
import { useAuth } from "../auth-hooks.js";
import { Link } from "../router.js";
import { useRouter } from "../router-hooks.js";
import "./home/home.css";
import { HomeBrandMark } from "./home/HomeIcons.js";

export function Layout({ children }: { children: ReactNode }) {
  const { status, account } = useAuth();
  const { location } = useRouter();

  const navLinkClass = (path: string, emphasis = false) => {
    const active = location.pathname === path;
    if (active) {
      return "inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-accent px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-accent-ink transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
    }
    if (emphasis) {
      return "inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-[#ffd641] px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-ink hover:bg-[#ffdf66] transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
    }
    return "inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-white px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-ink-secondary hover:bg-[#f8f5ee] hover:text-ink transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
  };

  return (
    <div className="sd-home sd-auth-backdrop flex min-h-screen flex-col text-[#211915]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:border-2 focus:border-[#211915] focus:bg-[#2441d5] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-40 border-b-2 border-[#211915]/10 bg-[#ebeff5]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 sm:py-3.5 lg:px-8">
          <Link
            to={status === "authenticated" ? "/app/dashboard" : "/"}
            className="flex shrink-0 items-center gap-2 rounded-lg text-xl font-extrabold tracking-tight text-[#211915] transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2441d5]"
          >
            <HomeBrandMark className="h-7 w-7 shrink-0" />
            <span className="sd-font-display">
              {APP_DISPLAY_NAME}
              <span className="text-[#2441d5]" aria-hidden="true">
                .
              </span>
            </span>
          </Link>

          <nav aria-label="Primary" className="flex flex-wrap items-center gap-2.5">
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
        className="mx-auto flex w-full max-w-5xl flex-1 items-center justify-center px-4 py-8 focus:outline-none sm:px-6 sm:py-12"
      >
        <div className="w-full">{children}</div>
      </main>

      <footer className="border-t-2 border-[#211915] bg-[#fdf5e9]">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <HomeBrandMark className="h-5 w-5 shrink-0" />
            <span className="sd-font-display text-base font-extrabold text-[#211915]">
              {APP_DISPLAY_NAME}.
            </span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <Link to="/privacy" className="font-semibold text-[#211915] hover:underline">
              Privacy
            </Link>
            <Link to="/terms" className="font-semibold text-[#211915] hover:underline">
              Terms
            </Link>
            <Link to="/contact" className="font-semibold text-[#211915] hover:underline">
              Contact
            </Link>
          </nav>
          <p className="text-xs font-medium text-[#524640]">
            Save links now. Revisit them with context later. · © 2026 {APP_DISPLAY_NAME}.
          </p>
        </div>
      </footer>
    </div>
  );
}
