import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import { Link } from "../../router.js";
import {
  HOME_CATEGORIES,
  HOME_CATEGORY_MAP,
  createHeroSampleResources,
  formatDemoRevisitDate,
  getLocalTodayIso,
  type HomeSampleResource,
} from "./home-data.js";
import {
  CategoryIcon,
  HeroUnderline,
  HomeIconArrowRight,
  HomeIconBell,
  HomeIconCalendar,
  HomeIconNote,
  HomeIconShield,
  HomeIconSparkles,
  SparkAccent,
} from "./HomeIcons.js";
import { prefersReducedMotion } from "./home-utils.js";

/**
 * Breakpoint hook distinguishing:
 * - "mobile": < 1024px (compact 6-card subset, responsive grid)
 * - "compact-desktop": 1024px–1279px (guaranteed non-overlapping 2-col staggered grid)
 * - "wide-desktop": >= 1280px (organic fluid percentage-width scattered canvas)
 */
type HeroLayoutMode = "mobile" | "compact-desktop" | "wide-desktop";

function readHeroLayoutMode(): HeroLayoutMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "wide-desktop";
  }
  if (window.matchMedia("(min-width: 1280px)").matches) return "wide-desktop";
  if (window.matchMedia("(min-width: 1024px)").matches) return "compact-desktop";
  return "mobile";
}

function useHeroLayoutMode(): HeroLayoutMode {
  const [mode, setMode] = useState<HeroLayoutMode>(() => readHeroLayoutMode());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mqWide = window.matchMedia("(min-width: 1280px)");
    const mqCompact = window.matchMedia("(min-width: 1024px)");
    const update = () => setMode(readHeroLayoutMode());
    // Sync immediately in case the viewport crossed a breakpoint before effect subscription.
    update();
    mqWide.addEventListener("change", update);
    mqCompact.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      mqWide.removeEventListener("change", update);
      mqCompact.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return mode;
}

interface CardSnapshot {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
}

export function HeroSection() {
  const { status, account } = useAuth();
  const isAuth = status === "authenticated" && Boolean(account);
  const layoutMode = useHeroLayoutMode();
  const isDesktop = layoutMode !== "mobile";
  const isWideScattered = layoutMode === "wide-desktop";

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const allResources = useMemo<readonly HomeSampleResource[]>(
    () => createHeroSampleResources(todayIso),
    [todayIso],
  );

  const [isOrganised, setIsOrganised] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // Stable refs for cross-element FLIP snapshot animations and active WAAPI cleanup.
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const prevSnapshotsRef = useRef<Map<string, CardSnapshot> | null>(null);
  const activeAnimationsRef = useRef<Animation[]>([]);
  const lastSelectedIdRef = useRef<string | null>(null);

  const visibleResources = useMemo<readonly HomeSampleResource[]>(
    () => (isDesktop ? allResources : allResources.filter((r) => r.showOnMobileHero)),
    [isDesktop, allResources],
  );

  const grouped = useMemo(() => {
    return HOME_CATEGORIES.map((cat) => ({
      category: cat,
      items: visibleResources.filter((r) => r.category === cat.id),
    }));
  }, [visibleResources]);

  const selectedResource = useMemo(
    () => visibleResources.find((r) => r.id === selectedId) ?? null,
    [visibleResources, selectedId],
  );

  const cancelActiveAnimations = useCallback(() => {
    for (const anim of activeAnimationsRef.current) {
      try {
        anim.cancel();
      } catch {
        // Animation already finished.
      }
    }
    activeAnimationsRef.current = [];
  }, []);

  // Cancel in-flight animations and discard stale snapshots synchronously before paint
  // on breakpoint change (and on unmount) so interrupted animations cannot distort new grids.
  useLayoutEffect(() => {
    cancelActiveAnimations();
    prevSnapshotsRef.current = null;
    return () => cancelActiveAnimations();
  }, [layoutMode, cancelActiveAnimations]);

  // Capture each card's CURRENT visible screen center and dimensions BEFORE toggling state
  // (even mid-flight during an interrupted WAAPI animation). We do NOT concatenate the
  // in-flight computed transform, preventing double-applied translation/scale on reversal.
  const handleToggle = useCallback(() => {
    const snapshots = new Map<string, CardSnapshot>();
    if (!prefersReducedMotion()) {
      for (const item of visibleResources) {
        const el = cardRefs.current.get(item.id);
        if (el) {
          const rect = el.getBoundingClientRect();
          snapshots.set(item.id, {
            centerX: rect.left + rect.width / 2,
            centerY: rect.top + rect.height / 2,
            width: rect.width,
            height: rect.height,
          });
        }
      }
    }
    prevSnapshotsRef.current = snapshots.size > 0 ? snapshots : null;
    setSelectedId(null);
    lastSelectedIdRef.current = null;
    setIsOrganised((prev) => {
      const next = !prev;
      setAnnouncement(
        next
          ? `Links organised into ${HOME_CATEGORIES.length} categories (${visibleResources.length} sample links). Select any link to view why it was saved.`
          : `Links returned to scattered view (${visibleResources.length} sample links).`,
      );
      return next;
    });
  }, [visibleResources]);

  // Run WAAPI FLIP animations after React commits the new layout.
  // Cancel any prior animations FIRST so `lastRect` and `endTransform` reflect the true
  // resting layout box and static CSS rotation, using center transform-origin to match
  // static rotated cards with zero end-of-animation snap.
  useLayoutEffect(() => {
    const prevSnapshots = prevSnapshotsRef.current;
    prevSnapshotsRef.current = null;
    if (!prevSnapshots || prefersReducedMotion()) return;

    cancelActiveAnimations();

    const nextAnims: Animation[] = [];
    visibleResources.forEach((item, index) => {
      const el = cardRefs.current.get(item.id);
      const first = prevSnapshots.get(item.id);
      if (!el || !first || typeof el.animate !== "function") return;

      const lastRect = el.getBoundingClientRect();
      const targetTransform =
        typeof window.getComputedStyle === "function"
          ? window.getComputedStyle(el).transform
          : "none";
      const endTransform = targetTransform && targetTransform !== "none" ? targetTransform : "";

      const lastCenterX = lastRect.left + lastRect.width / 2;
      const lastCenterY = lastRect.top + lastRect.height / 2;
      const dx = first.centerX - lastCenterX;
      const dy = first.centerY - lastCenterY;
      const dw = first.width > 0 && lastRect.width > 0 ? first.width / lastRect.width : 1;
      const dh = first.height > 0 && lastRect.height > 0 ? first.height / lastRect.height : 1;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(dw - 1) < 0.01) {
        return;
      }

      const anim = el.animate(
        [
          {
            transformOrigin: "center center",
            transform: `translate(${dx}px, ${dy}px) scale(${dw}, ${dh}) ${endTransform}`.trim(),
          },
          {
            transformOrigin: "center center",
            transform: `translate(0px, 0px) scale(1, 1) ${endTransform}`.trim(),
          },
        ],
        {
          duration: 540,
          delay: Math.min(index * 22, 180),
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "backwards",
        },
      );
      nextAnims.push(anim);
    });
    activeAnimationsRef.current = nextAnims;
  }, [isOrganised, visibleResources, cancelActiveAnimations]);

  const setCardRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) cardRefs.current.set(id, el);
      else cardRefs.current.delete(id);
    },
    [],
  );

  const handleCloseDetails = useCallback(() => {
    const restoreId = lastSelectedIdRef.current ?? selectedId;
    setSelectedId(null);
    lastSelectedIdRef.current = null;
    if (restoreId) {
      window.requestAnimationFrame(() => {
        const cardBtn = cardRefs.current.get(restoreId);
        if (cardBtn && cardBtn.isConnected) cardBtn.focus();
      });
    }
  }, [selectedId]);

  const renderCardContent = (item: HomeSampleResource, inOrganisedGrid: boolean) => {
    const cat = HOME_CATEGORY_MAP[item.category];
    return (
      <div className="flex items-start gap-2 sm:gap-2.5">
        <span
          className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg sm:h-8 sm:w-8"
          style={{ backgroundColor: cat.softBg, color: cat.inkColor }}
          aria-hidden="true"
        >
          <CategoryIcon category={item.category} className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-snug font-bold text-[#211915] sm:text-sm">{item.title}</p>
          <p className="sd-font-mono mt-0.5 truncate text-[10px] text-[#524640] sm:text-[11px]">
            {item.domain}
          </p>
          {inOrganisedGrid && item.revisitDate ? (
            <p
              className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold"
              style={{ color: cat.inkColor }}
            >
              <HomeIconCalendar className="h-3 w-3 shrink-0" />
              <span>{formatDemoRevisitDate(item.revisitDate, todayIso)}</span>
            </p>
          ) : null}
        </div>
      </div>
    );
  };

  const renderCard = (item: HomeSampleResource, slotIndex: number, inOrganisedGrid: boolean) => {
    const isSelected = selectedId === item.id;

    // Organised cards are interactive disclosure buttons.
    if (inOrganisedGrid) {
      return (
        <button
          key={item.id}
          ref={setCardRef(item.id)}
          type="button"
          data-card-id={item.id}
          data-selected={isSelected}
          aria-pressed={isSelected}
          onClick={() => {
            setSelectedId((prev) => {
              const next = prev === item.id ? null : item.id;
              lastSelectedIdRef.current = next;
              return next;
            });
          }}
          className="sd-hero-card w-full cursor-pointer p-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2441d5] sm:p-3"
        >
          {renderCardContent(item, true)}
        </button>
      );
    }

    // Scattered cards are informational preview cards (non-interactive; zero dead tab stops).
    const scatteredClasses = isWideScattered
      ? `sd-hero-card sd-scattered-slot-${slotIndex} absolute p-2.5 text-left`
      : `sd-hero-card w-full p-2.5 text-left ${slotIndex % 2 === 0 ? "-rotate-1" : "rotate-1"}`;

    return (
      <div
        key={item.id}
        ref={setCardRef(item.id)}
        data-card-id={item.id}
        className={scatteredClasses}
      >
        {renderCardContent(item, false)}
      </div>
    );
  };

  return (
    <section
      aria-labelledby="home-hero-heading"
      className="sd-hero-surface border-b-2 border-[#211915]"
    >
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-14 lg:px-8 lg:py-16">
        <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-10">
          {/* Copy & Actions */}
          <div className="space-y-4 sm:space-y-5 lg:col-span-5">
            <p className="inline-flex items-center gap-2 rounded-full border-2 border-[#211915]/15 bg-[#d9c9f5]/70 px-3 py-1 text-[11px] font-bold tracking-wide text-[#211915] uppercase sm:px-3.5 sm:text-xs">
              <HomeIconSparkles className="h-3.5 w-3.5" />
              <span>
                {isOrganised ? "Your link library, with context" : "Your internet, organised."}
              </span>
            </p>

            <h1
              id="home-hero-heading"
              tabIndex={-1}
              className="sd-font-display text-[clamp(2.25rem,4.3vw,3.75rem)] leading-[1.05] font-extrabold tracking-tight text-[#211915] focus:outline-none focus-visible:outline-none"
            >
              {isOrganised ? (
                <>
                  There. Everything <br />
                  has a{" "}
                  <span className="relative inline-block whitespace-nowrap">
                    home.
                    <HeroUnderline className="absolute -bottom-1.5 left-0 h-3 w-full" />
                  </span>
                </>
              ) : (
                <>
                  You saved it <br />
                  for a reason. <br />
                  Do you remember{" "}
                  <span className="relative inline-block whitespace-nowrap">
                    why?
                    <HeroUnderline className="absolute -bottom-1.5 left-0 h-3 w-full" />
                  </span>
                </>
              )}
            </h1>

            <p className="max-w-lg text-sm leading-relaxed text-[#3a2e28] sm:text-base lg:text-lg">
              {isOrganised
                ? "Same saved links — now grouped by topic, with personal context and revisit reminders. Click any card below to inspect why it was saved."
                : "Save what matters. Remember why. Revisit when it counts."}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleToggle}
                aria-pressed={isOrganised}
                className="sd-btn-primary inline-flex min-h-[46px] cursor-pointer items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold whitespace-nowrap sm:min-h-[48px] sm:px-6 sm:py-3 sm:text-base"
              >
                <HomeIconSparkles className="h-4 w-4" />
                <span>{isOrganised ? "Make a mess again" : "Organise my links"}</span>
              </button>

              {isAuth ? (
                <Link
                  to="/app/dashboard"
                  className="sd-btn-secondary inline-flex min-h-[46px] items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold whitespace-nowrap sm:min-h-[48px] sm:px-6 sm:py-3 sm:text-base"
                >
                  <span>Open SaveDue</span>
                  <HomeIconArrowRight />
                </Link>
              ) : (
                <Link
                  to="/register"
                  className="sd-btn-secondary inline-flex min-h-[46px] items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold whitespace-nowrap sm:min-h-[48px] sm:px-6 sm:py-3 sm:text-base"
                >
                  <span>Get started</span>
                  <HomeIconArrowRight />
                </Link>
              )}
            </div>

            <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs font-semibold text-[#3a2e28] sm:gap-x-5 sm:text-sm">
              <li className="inline-flex items-center gap-1.5">
                <HomeIconShield className="h-4 w-4 text-[#15803d]" />
                <span>Private by default</span>
              </li>
              <li className="inline-flex items-center gap-1.5">
                <HomeIconSparkles className="h-4 w-4 text-[#2441d5]" />
                <span>Optional AI assistance</span>
              </li>
              <li className="inline-flex items-center gap-1.5">
                <HomeIconBell className="h-4 w-4 text-[#c24b1c]" />
                <span>Revisit reminders</span>
              </li>
            </ul>

            <p className="sr-only" role="status" aria-live="polite">
              {announcement}
            </p>
          </div>

          {/* Interactive Resource Canvas */}
          <div className="relative lg:col-span-7">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs font-semibold text-[#524640]">
              <span>Interactive example · {visibleResources.length} sample links</span>
              {isOrganised ? <span>Click any link for context</span> : <span>Scattered view</span>}
            </div>

            {isOrganised ? (
              <div
                data-hero-canvas="organised"
                data-hero-layout={layoutMode}
                className="rounded-[20px] border-2 border-[#211915]/20 bg-white/75 p-3 shadow-sm sm:p-4"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {grouped.map(({ category, items }) => (
                    <div
                      key={category.id}
                      data-category-group={category.id}
                      className={`rounded-2xl border-2 border-[#211915]/15 p-2.5 sm:p-3 ${category.bgClass}`}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <h2
                          className="sd-font-display inline-flex items-center gap-1.5 text-sm font-bold"
                          style={{ color: category.inkColor }}
                        >
                          <CategoryIcon category={category.id} className="h-4 w-4" />
                          <span>{category.label}</span>
                        </h2>
                        <span
                          className="sd-font-mono inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-white px-2 text-xs font-bold"
                          style={{ color: category.inkColor }}
                        >
                          {items.length}
                        </span>
                      </div>
                      <div className="space-y-2">
                        {items.map((item, idx) => renderCard(item, idx, true))}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Selected resource context disclosure */}
                {selectedResource ? (
                  <div
                    role="region"
                    aria-label={`Details for ${selectedResource.title}`}
                    className="mt-3 rounded-2xl border-2 border-[#2441d5] bg-white p-3.5 shadow-sm sm:p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold tracking-wide text-[#2441d5] uppercase">
                          Sample fixture details
                        </p>
                        <h3 className="sd-font-display mt-0.5 text-base font-extrabold text-[#211915]">
                          {selectedResource.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={handleCloseDetails}
                        className="cursor-pointer rounded-lg border border-[#211915]/25 px-2.5 py-1 text-xs font-semibold text-[#211915] hover:bg-[#ebeff5]"
                      >
                        Close
                      </button>
                    </div>
                    <p className="mt-2 text-sm text-[#3a2e28]">{selectedResource.sampleSummary}</p>
                    <p className="mt-2 inline-flex items-start gap-1.5 text-xs font-medium text-[#211915]">
                      <HomeIconNote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6d47b8]" />
                      <span>
                        <strong>Why saved:</strong> {selectedResource.note}
                      </span>
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className="rounded-full px-2.5 py-0.5 font-semibold"
                        style={{
                          backgroundColor: HOME_CATEGORY_MAP[selectedResource.category].softBg,
                          color: HOME_CATEGORY_MAP[selectedResource.category].inkColor,
                        }}
                      >
                        {HOME_CATEGORY_MAP[selectedResource.category].label}
                      </span>
                      {selectedResource.tags.map((tag) => (
                        <span
                          key={tag}
                          className="sd-font-mono rounded-full bg-[#ebeff5] px-2 py-0.5 text-[#3a2e28]"
                        >
                          #{tag}
                        </span>
                      ))}
                      <span className="ml-auto inline-flex items-center gap-1 font-semibold text-[#211915]">
                        <HomeIconCalendar className="h-3.5 w-3.5 text-[#c24b1c]" />
                        <span>{formatDemoRevisitDate(selectedResource.revisitDate, todayIso)}</span>
                      </span>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="relative">
                <SparkAccent
                  className="pointer-events-none absolute -top-5 left-1 hidden h-8 w-8 xl:block"
                  color="#FFD641"
                />
                <SparkAccent
                  className="pointer-events-none absolute -right-2 bottom-10 hidden h-8 w-8 rotate-45 xl:block"
                  color="#2441D5"
                />
                <div
                  data-hero-canvas="scattered"
                  data-hero-layout={layoutMode}
                  className={
                    isWideScattered
                      ? "relative h-[470px] w-full overflow-x-clip"
                      : "grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 sm:gap-3"
                  }
                >
                  {visibleResources.map((item, idx) => renderCard(item, idx, false))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
