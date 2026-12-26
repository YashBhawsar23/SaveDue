import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "../../auth-hooks.js";
import { Link } from "../../router.js";
import { HomeBrandMark, HomeIconClose, HomeIconMenu } from "./HomeIcons.js";
import { scrollToHomeSection } from "./home-utils.js";

const SECTION_LINKS = [
  { id: "how-it-works", label: "How it works" },
  { id: "playground", label: "Features" },
  { id: "faq", label: "FAQ" },
] as const;

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function HomeHeader() {
  const { status, account } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const skipRestoreFocusRef = useRef(false);
  const isAuth = status === "authenticated" && Boolean(account);

  const closeDrawer = useCallback((skipRestoreFocus = false) => {
    skipRestoreFocusRef.current = skipRestoreFocus;
    setMobileOpen(false);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Mark the main React root inert while the portaled drawer is open so
    // clicks, focus, and screen-reader traversal cannot escape into background content.
    const rootEl = document.getElementById("root");
    const prevInert = rootEl ? rootEl.hasAttribute("inert") : false;
    if (rootEl) rootEl.setAttribute("inert", "");

    const opener = menuBtnRef.current;
    skipRestoreFocusRef.current = false;
    const timer = window.setTimeout(() => closeBtnRef.current?.focus(), 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer(false);
        return;
      }

      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);

      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;

      if (event.shiftKey) {
        if (!active || active === first || !dialogRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      if (rootEl && !prevInert) rootEl.removeAttribute("inert");
      const shouldRestore = !skipRestoreFocusRef.current;
      skipRestoreFocusRef.current = false;
      if (shouldRestore && opener && opener.isConnected) {
        opener.focus();
      }
    };
  }, [mobileOpen, closeDrawer]);

  useEffect(() => {
    if (!mobileOpen || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) closeDrawer(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [mobileOpen, closeDrawer]);

  const handleSectionClick = (
    event: MouseEvent<HTMLAnchorElement>,
    sectionId: string,
    fromDrawer = false,
  ) => {
    event.preventDefault();
    if (fromDrawer) {
      closeDrawer(true);
    }
    // Use replaceState so existing router history `__srIdx` and `__srScope` stay
    // strictly unique and uncorrupted while updating the fragment URL.
    if (window.location.hash !== `#${sectionId}`) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}#${sectionId}`,
      );
    }
    if (fromDrawer) {
      // Wait one frame for `inert` removal and scroll unlock before focusing destination.
      window.requestAnimationFrame(() => scrollToHomeSection(sectionId));
    } else {
      scrollToHomeSection(sectionId);
    }
  };

  const drawer =
    mobileOpen && typeof document !== "undefined"
      ? createPortal(
          <div className="sd-home sd-home-portal fixed inset-0 z-50 md:hidden">
            <div
              aria-hidden="true"
              onClick={() => closeDrawer(false)}
              className="fixed inset-0 bg-[#211915]/45"
            />
            <div
              ref={dialogRef}
              id="home-mobile-menu"
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              className="fixed inset-y-0 right-0 flex h-[100dvh] w-72 max-w-[85vw] flex-col overflow-y-auto border-l-2 border-[#211915] bg-[#fdf5e9] p-5 shadow-2xl"
            >
              <div className="mb-6 flex items-center justify-between">
                <span className="sd-font-display flex items-center gap-2 text-lg font-extrabold text-[#211915]">
                  <HomeBrandMark className="h-6 w-6" />
                  <span>{APP_DISPLAY_NAME}.</span>
                </span>
                <button
                  ref={closeBtnRef}
                  type="button"
                  onClick={() => closeDrawer(false)}
                  aria-label="Close navigation menu"
                  className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915]"
                >
                  <HomeIconClose />
                </button>
              </div>

              <nav aria-label="Mobile" className="flex flex-1 flex-col gap-2">
                {SECTION_LINKS.map((item) => (
                  <a
                    key={item.id}
                    href={`#${item.id}`}
                    onClick={(e) => handleSectionClick(e, item.id, true)}
                    className="flex min-h-[44px] items-center rounded-xl px-3 py-2 text-base font-semibold text-[#211915] transition-none hover:bg-[#ffd641]/40"
                  >
                    {item.label}
                  </a>
                ))}

                <div className="mt-4 flex flex-col gap-2.5 border-t-2 border-[#211915]/15 pt-4">
                  {isAuth ? (
                    <>
                      <Link
                        to="/app/dashboard"
                        onClick={() => closeDrawer(true)}
                        className="sd-btn-primary inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-sm font-semibold transition-none"
                      >
                        Open SaveDue
                      </Link>
                      <Link
                        to="/app"
                        onClick={() => closeDrawer(true)}
                        className="sd-btn-secondary inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-sm font-semibold transition-none"
                      >
                        Open Library
                      </Link>
                    </>
                  ) : (
                    <>
                      <Link
                        to="/register"
                        onClick={() => closeDrawer(true)}
                        className="sd-btn-primary inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-sm font-semibold transition-none"
                      >
                        Get started
                      </Link>
                      <Link
                        to="/sign-in"
                        onClick={() => closeDrawer(true)}
                        className="sd-btn-secondary inline-flex min-h-[44px] items-center justify-center rounded-full px-4 py-2 text-sm font-semibold transition-none"
                      >
                        Sign in
                      </Link>
                    </>
                  )}
                </div>
              </nav>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <header className="sticky top-0 z-40 border-b-2 border-[#211915]/10 bg-[#ebeff5]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 sm:py-3.5 lg:px-8">
          <Link
            to={isAuth ? "/app/dashboard" : "/"}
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

          {/* Desktop navigation */}
          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            <div className="flex items-center gap-5">
              {SECTION_LINKS.map((item) => (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  onClick={(e) => handleSectionClick(e, item.id, false)}
                  className="rounded-md px-2 py-1.5 text-sm font-semibold whitespace-nowrap text-[#211915] transition-none hover:underline hover:decoration-[#ffd641] hover:decoration-4 hover:underline-offset-4"
                >
                  {item.label}
                </a>
              ))}
            </div>

            <div className="flex items-center gap-2.5">
              {isAuth ? (
                <>
                  <Link
                    to="/app"
                    className="inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-white px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-[#211915] transition-none hover:bg-[#f8f5ee]"
                  >
                    Open Library
                  </Link>
                  <Link
                    to="/app/dashboard"
                    className="inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-[#2441d5] px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-white transition-none hover:bg-[#1c34ae]"
                  >
                    Open SaveDue
                  </Link>
                </>
              ) : (
                <>
                  <Link
                    to="/sign-in"
                    className="inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-white px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-[#211915] transition-none hover:bg-[#f8f5ee]"
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/register"
                    className="inline-flex min-h-[40px] items-center rounded-full border-2 border-[#211915] bg-[#2441d5] px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-white transition-none hover:bg-[#1c34ae]"
                  >
                    Get started
                  </Link>
                </>
              )}
            </div>
          </nav>

          {/* Mobile menu button */}
          <button
            ref={menuBtnRef}
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
            aria-controls="home-mobile-menu"
            className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border-2 border-[#211915] bg-white text-[#211915] md:hidden"
          >
            <HomeIconMenu />
          </button>
        </div>
      </header>
      {drawer}
    </>
  );
}
