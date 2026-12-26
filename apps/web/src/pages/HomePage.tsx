import { useEffect, type MouseEvent } from "react";
import { CategoryMarquee } from "../components/home/CategoryMarquee.js";
import { ComparisonSection } from "../components/home/ComparisonSection.js";
import { FaqSection } from "../components/home/FaqSection.js";
import { FinalCtaSection } from "../components/home/FinalCtaSection.js";
import { FounderStorySection } from "../components/home/FounderStorySection.js";
import { HeroSection } from "../components/home/HeroSection.js";
import { HomeFooter } from "../components/home/HomeFooter.js";
import { HomeHeader } from "../components/home/HomeHeader.js";
import { PlaygroundSection } from "../components/home/PlaygroundSection.js";
import { PrivacyTrustSection } from "../components/home/PrivacyTrustSection.js";
import { WorkflowSection } from "../components/home/WorkflowSection.js";
import { prefersReducedMotion, scrollToHomeSection } from "../components/home/home-utils.js";
import "../components/home/home.css";

const KNOWN_SECTIONS = new Set(["how-it-works", "playground", "compare", "faq"]);

/**
 * Official SaveDue public homepage (`/`).
 * Renders its own full-bleed scoped shell (single `<header>`, `<main id="main-content">`,
 * `<footer>`, and skip link) without altering `Layout` on auth or other public routes.
 */
export function HomePage() {
  // Handle direct section fragment navigation on load (e.g. `/#faq`, `/#how-it-works`)
  // and browser Back/Forward hash changes without modifying router `sanitizeReturnPath`.
  useEffect(() => {
    const syncHash = () => {
      const id = window.location.hash.replace(/^#/, "");
      if (KNOWN_SECTIONS.has(id)) {
        window.requestAnimationFrame(() => scrollToHomeSection(id));
      }
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const handleSkipToMain = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (window.location.hash !== "#main-content") {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}#main-content`,
      );
    }
    const main = document.getElementById("main-content");
    if (main) {
      if (typeof main.scrollIntoView === "function") {
        main.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "start",
        });
      }
      main.focus({ preventScroll: true });
    }
  };

  return (
    <div className="sd-home flex min-h-screen flex-col">
      <a
        href="#main-content"
        onClick={handleSkipToMain}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:border-2 focus:border-[#211915] focus:bg-[#ffd641] focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-[#211915]"
      >
        Skip to main content
      </a>

      <HomeHeader />

      <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
        <HeroSection />
        <CategoryMarquee />
        <WorkflowSection />
        <PlaygroundSection />
        <ComparisonSection />
        <PrivacyTrustSection />
        <FounderStorySection />
        <FaqSection />
        <FinalCtaSection />
      </main>

      <HomeFooter />
    </div>
  );
}
