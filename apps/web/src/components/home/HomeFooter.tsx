import { APP_DISPLAY_NAME } from "@saved-resources/shared/constants";
import type { MouseEvent } from "react";
import { useAuth } from "../../auth-hooks.js";
import { Link } from "../../router.js";
import { HomeBrandMark } from "./HomeIcons.js";
import { scrollToHomeSection } from "./home-utils.js";

export function HomeFooter() {
  const { status, account } = useAuth();
  const isAuth = status === "authenticated" && Boolean(account);

  const handleSection = (event: MouseEvent<HTMLAnchorElement>, sectionId: string) => {
    event.preventDefault();
    if (window.location.hash !== `#${sectionId}`) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}#${sectionId}`,
      );
    }
    scrollToHomeSection(sectionId);
  };

  return (
    <footer className="border-t-2 border-[#211915] bg-[#fdf5e9]">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 md:flex-row md:items-center md:justify-between lg:px-8">
        <div className="flex items-center gap-2.5">
          <HomeBrandMark className="h-6 w-6 shrink-0" />
          <span className="sd-font-display text-lg font-extrabold text-[#211915]">
            {APP_DISPLAY_NAME}.
          </span>
        </div>

        <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <a
            href="#how-it-works"
            onClick={(e) => handleSection(e, "how-it-works")}
            className="font-semibold text-[#211915] hover:underline"
          >
            How it works
          </a>
          <a
            href="#playground"
            onClick={(e) => handleSection(e, "playground")}
            className="font-semibold text-[#211915] hover:underline"
          >
            Features
          </a>
          <a
            href="#compare"
            onClick={(e) => handleSection(e, "compare")}
            className="font-semibold text-[#211915] hover:underline"
          >
            Compare
          </a>
          <a
            href="#faq"
            onClick={(e) => handleSection(e, "faq")}
            className="font-semibold text-[#211915] hover:underline"
          >
            FAQ
          </a>
          {isAuth ? (
            <Link to="/app/dashboard" className="font-semibold text-[#211915] hover:underline">
              Open SaveDue
            </Link>
          ) : (
            <>
              <Link to="/sign-in" className="font-semibold text-[#211915] hover:underline">
                Sign in
              </Link>
              <Link to="/register" className="font-semibold text-[#211915] hover:underline">
                Get started
              </Link>
            </>
          )}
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

        <p className="text-xs font-medium text-[#524640]">© 2026 {APP_DISPLAY_NAME}.</p>
      </div>
    </footer>
  );
}
