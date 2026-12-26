import { useEffect, useState } from "react";
import { MARQUEE_CATEGORIES } from "./home-data.js";
import { prefersReducedMotion } from "./home-utils.js";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

export function CategoryMarquee() {
  const [paused, setPaused] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  const renderItems = (ariaHidden: boolean) => (
    <ul
      aria-hidden={ariaHidden || undefined}
      className={`${ariaHidden ? "sd-marquee-dup " : "sd-marquee-orig "}flex shrink-0 items-center gap-6 px-3 py-3.5 sm:gap-8`}
    >
      {MARQUEE_CATEGORIES.map((label) => (
        <li
          key={`${ariaHidden ? "dup" : "orig"}-${label}`}
          className="inline-flex items-center gap-6 whitespace-nowrap sm:gap-8"
        >
          <span className="sd-font-display text-sm font-extrabold tracking-wider text-[#211915] sm:text-base">
            {label}
          </span>
          <span aria-hidden="true" className="text-base text-[#211915]">
            ✦
          </span>
        </li>
      ))}
    </ul>
  );

  return (
    <section
      aria-label="Example resource categories"
      className="relative flex items-center border-b-2 border-[#211915] bg-[#ffd641]"
    >
      <div className="min-w-0 flex-1 overflow-x-clip">
        <div className="sd-marquee-track" data-paused={paused || reducedMotion}>
          {renderItems(false)}
          {!reducedMotion ? renderItems(true) : null}
        </div>
      </div>
      {!reducedMotion ? (
        <div className="shrink-0 border-l-2 border-[#211915] bg-[#ffd641] px-2.5 py-2 sm:px-3">
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-pressed={paused}
            aria-label={paused ? "Resume scrolling categories" : "Pause scrolling categories"}
            className="inline-flex min-h-[36px] min-w-[36px] cursor-pointer items-center justify-center rounded-lg border-2 border-[#211915] bg-white px-2.5 text-xs font-bold text-[#211915] hover:bg-[#fdf5e9]"
          >
            {paused ? "Play" : "Pause"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
