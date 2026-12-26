/**
 * Narrowly scoped in-page section scrolling helper for the homepage.
 * Avoids sending fragment-only destinations through the custom `Link` component
 * (preserving `sanitizeReturnPath` and Stage 07 history protections untouched).
 */
export function scrollToHomeSection(sectionId: string): void {
  if (typeof document === "undefined") return;
  const target = document.getElementById(sectionId);
  if (!target) return;

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "start" });
  }

  // Focus section heading for keyboard / assistive-technology users without shifting scroll.
  const heading = target.querySelector<HTMLElement>("h2, h3");
  if (heading) {
    if (!heading.hasAttribute("tabindex")) {
      heading.setAttribute("tabindex", "-1");
    }
    heading.focus({ preventScroll: true });
  }
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
