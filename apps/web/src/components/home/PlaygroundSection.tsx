import { validateAndNormalizeResourceUrl } from "@saved-resources/shared/resource-url";
import { useMemo, useState, type FormEvent } from "react";
import {
  HOME_CATEGORIES,
  HOME_CATEGORY_MAP,
  createHeroSampleResources,
  formatDemoRevisitDate,
  getLocalTodayIso,
  isDemoDateUpcoming,
  type HomeCategoryId,
  type HomeSampleResource,
} from "./home-data.js";
import {
  CategoryIcon,
  HomeIconCalendar,
  HomeIconNote,
  HomeIconPlus,
  HomeIconSearch,
  HomeIconSparkles,
} from "./HomeIcons.js";

const MAX_DEMO_ITEMS = 12;
const MAX_DEMO_NOTE_CHARS = 240;

type FilterTab = "all" | HomeCategoryId | "upcoming";

function initialDemoItems(todayIso: string): HomeSampleResource[] {
  return createHeroSampleResources(todayIso).slice(0, 6);
}

export function PlaygroundSection() {
  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const [items, setItems] = useState<HomeSampleResource[]>(() => initialDemoItems(todayIso));
  const [activeFilter, setActiveFilter] = useState<FilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>("res-frontend-role");

  const [newUrl, setNewUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const filterTabs = useMemo(() => {
    const upcomingCount = items.filter((it) => isDemoDateUpcoming(it.revisitDate, todayIso)).length;
    return [
      { id: "all" as const, label: "All", count: items.length },
      ...HOME_CATEGORIES.map((cat) => ({
        id: cat.id,
        label: cat.label,
        count: items.filter((it) => it.category === cat.id).length,
      })),
      { id: "upcoming" as const, label: "Upcoming", count: upcomingCount },
    ];
  }, [items, todayIso]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (activeFilter === "upcoming" && !isDemoDateUpcoming(item.revisitDate, todayIso)) {
        return false;
      }
      if (activeFilter !== "all" && activeFilter !== "upcoming" && item.category !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.domain.toLowerCase().includes(q) ||
        item.note.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [items, activeFilter, searchQuery, todayIso]);

  // Keep selected resource strictly consistent with the currently filtered list.
  const selectedItem = useMemo(
    () => filteredItems.find((it) => it.id === selectedId) ?? filteredItems[0] ?? null,
    [filteredItems, selectedId],
  );

  const handleAddSample = (event: FormEvent) => {
    event.preventDefault();
    setUrlError(null);
    setStatusMessage(null);

    if (items.length >= MAX_DEMO_ITEMS) {
      setUrlError(`Demo list is limited to ${MAX_DEMO_ITEMS} sample links. Reset to try again.`);
      return;
    }

    const validated = validateAndNormalizeResourceUrl(newUrl);
    if (!validated.valid) {
      setUrlError(validated.error);
      return;
    }

    if (items.some((it) => it.url === validated.normalisedUrl)) {
      setUrlError("That link is already in this sample library.");
      return;
    }

    let domain = "example.com";
    try {
      domain = new URL(validated.normalisedUrl).hostname.replace(/^www\./, "");
    } catch {
      // Fall back to safe label.
    }

    const newItem: HomeSampleResource = {
      id: `demo-${Date.now()}`,
      title: `Saved link from ${domain}`,
      domain,
      url: validated.normalisedUrl,
      category: activeFilter !== "all" && activeFilter !== "upcoming" ? activeFilter : "reading",
      tags: ["sample"],
      sampleSummary:
        "Local demo placeholder only — SaveDue did not fetch or analyse the URL you entered.",
      note: "",
      revisitDate: null,
      showOnMobileHero: false,
    };

    const switchedFromUpcoming = activeFilter === "upcoming";
    const clearedSearch = searchQuery.trim().length > 0;
    setItems((prev) => [newItem, ...prev]);
    if (switchedFromUpcoming) setActiveFilter("all");
    if (clearedSearch) setSearchQuery("");
    setSelectedId(newItem.id);
    setNewUrl("");
    setStatusMessage(
      switchedFromUpcoming
        ? "Added locally to the interactive demo and switched filter to All so you can view it. No network request was made."
        : clearedSearch
          ? "Added locally to the interactive demo and cleared search so you can view it. No network request was made."
          : "Added locally to the interactive demo. No network request was made.",
    );
  };

  const handleNoteChange = (itemId: string, nextNote: string) => {
    const bounded = nextNote.slice(0, MAX_DEMO_NOTE_CHARS);
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, note: bounded } : it)));
  };

  const handleDateChange = (itemId: string, nextDate: string) => {
    setItems((prev) =>
      prev.map((it) => (it.id === itemId ? { ...it, revisitDate: nextDate || null } : it)),
    );
  };

  const handleReset = () => {
    const fresh = initialDemoItems(todayIso);
    setItems(fresh);
    setActiveFilter("all");
    setSearchQuery("");
    setSelectedId(fresh[0]!.id);
    setNewUrl("");
    setUrlError(null);
    setStatusMessage("Demo reset to the original sample library.");
  };

  return (
    <section
      id="playground"
      aria-labelledby="playground-heading"
      className="scroll-mt-20 border-b-2 border-[#211915] bg-[#ebeff5] py-10 sm:py-16 lg:py-20"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2">
            <p className="sd-font-mono inline-flex items-center gap-1.5 rounded-full border-2 border-[#211915]/20 bg-white px-3 py-1 text-xs font-semibold text-[#211915]">
              <HomeIconSparkles className="h-3.5 w-3.5 text-[#2441d5]" />
              <span>Interactive example · local sample data only</span>
            </p>
            <h2
              id="playground-heading"
              tabIndex={-1}
              className="sd-font-display text-[clamp(2rem,4vw,3rem)] leading-[1.08] font-extrabold tracking-tight text-[#211915] focus:outline-none"
            >
              Meet your smarter library.
            </h2>
            <p className="max-w-2xl text-sm text-[#3a2e28] sm:text-base">
              Try saving a sample link, searching notes and tags, editing why it matters, or picking
              a revisit date. Nothing is fetched, sent, or stored outside this preview.
            </p>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="sd-btn-secondary inline-flex min-h-[42px] shrink-0 cursor-pointer items-center justify-center rounded-full px-4 py-2 text-xs font-bold sm:text-sm"
          >
            Reset demo
          </button>
        </div>

        <div className="overflow-hidden rounded-[22px] border-2 border-[#211915] bg-white shadow-[6px_6px_0_0_#211915]">
          {/* Toolbar: Search + Add Sample URL */}
          <div className="border-b-2 border-[#211915]/15 bg-[#fdf5e9] p-4 sm:p-5">
            <div className="grid gap-3 lg:grid-cols-12">
              <div className="relative lg:col-span-5">
                <label htmlFor="demo-search" className="sr-only">
                  Search sample library
                </label>
                <HomeIconSearch className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[#524640]" />
                <input
                  id="demo-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search titles, domains, tags, or notes..."
                  className="min-h-[44px] w-full rounded-xl border-2 border-[var(--color-border-control)] bg-white py-2 pr-3 pl-10 text-sm text-[#211915] placeholder:text-[#524640]/80 hover:border-[var(--color-border-control-hover)] focus:border-[#2441d5]"
                />
              </div>

              <form
                onSubmit={handleAddSample}
                noValidate
                className="flex flex-col gap-2 sm:flex-row lg:col-span-7"
              >
                <label htmlFor="demo-add-url" className="sr-only">
                  Sample link URL
                </label>
                <input
                  id="demo-add-url"
                  type="url"
                  inputMode="url"
                  value={newUrl}
                  onChange={(e) => {
                    setNewUrl(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder="Try pasting https://example.com/resource"
                  className="min-h-[44px] flex-1 rounded-xl border-2 border-[var(--color-border-control)] bg-white px-3.5 py-2 text-sm text-[#211915] placeholder:text-[#524640]/80 hover:border-[var(--color-border-control-hover)] focus:border-[#2441d5]"
                />
                <button
                  type="submit"
                  className="sd-btn-primary inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap"
                >
                  <HomeIconPlus className="h-4 w-4" />
                  <span>Add sample</span>
                </button>
              </form>
            </div>

            {urlError ? (
              <p
                role="alert"
                className="mt-2.5 rounded-lg border border-[#b42318]/30 bg-[#fef3f2] px-3 py-2 text-xs font-semibold text-[#912018]"
              >
                {urlError}
              </p>
            ) : null}

            {statusMessage ? (
              <p
                role="status"
                aria-live="polite"
                className="mt-2.5 rounded-lg border border-[#15803d]/30 bg-[#e2f3ea] px-3 py-2 text-xs font-semibold text-[#14532d]"
              >
                {statusMessage}
              </p>
            ) : null}

            {/* Filter chips */}
            <div
              role="group"
              aria-label="Filter sample library"
              className="mt-4 flex flex-wrap gap-2"
            >
              {filterTabs.map((tab) => {
                const active = activeFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveFilter(tab.id)}
                    className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full border-2 px-3.5 py-1 text-xs font-bold transition-none ${
                      active
                        ? "border-[#211915] bg-[#2441d5] text-white"
                        : "border-[#211915]/20 bg-white text-[#211915] hover:border-[#211915]"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`sd-font-mono rounded-full px-1.5 py-0.5 text-[11px] ${
                        active ? "bg-white/20 text-white" : "bg-[#ebeff5] text-[#3a2e28]"
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Main Split View: Sample List + Editable Context Detail */}
          <div className="grid divide-y-2 divide-[#211915]/10 lg:grid-cols-12 lg:divide-x-2 lg:divide-y-0">
            <div className="min-w-0 p-4 sm:p-5 lg:col-span-7">
              {filteredItems.length === 0 ? (
                <div className="rounded-xl border-2 border-dashed border-[#211915]/25 bg-[#fdf5e9] p-8 text-center">
                  <p className="sd-font-display text-base font-bold text-[#211915]">
                    No sample links match your search
                  </p>
                  <p className="mt-1 text-xs text-[#524640]">
                    Try another keyword or clear your filters to browse the demo library.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setActiveFilter("all");
                    }}
                    className="sd-btn-secondary mt-4 inline-flex min-h-[40px] cursor-pointer items-center rounded-full px-4 py-1.5 text-xs font-bold"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {filteredItems.map((item) => {
                    const cat = HOME_CATEGORY_MAP[item.category];
                    const isSelected = selectedItem?.id === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(item.id)}
                          aria-pressed={isSelected}
                          className={`flex w-full cursor-pointer items-start gap-3 rounded-xl border-2 p-3 text-left transition-none ${
                            isSelected
                              ? "border-[#2441d5] bg-[#e7ecff]/50"
                              : "border-[#211915]/15 bg-white hover:border-[#211915]/45"
                          }`}
                        >
                          <span
                            className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                            style={{ backgroundColor: cat.softBg, color: cat.inkColor }}
                            aria-hidden="true"
                          >
                            <CategoryIcon category={item.category} className="h-4 w-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-bold break-words text-[#211915] [overflow-wrap:anywhere]">
                              {item.title}
                            </p>
                            <p className="sd-font-mono min-w-0 truncate text-xs text-[#524640]">
                              {item.domain}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                              <span
                                className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                                style={{ backgroundColor: cat.softBg, color: cat.inkColor }}
                              >
                                {cat.label}
                              </span>
                              {item.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="sd-font-mono rounded-full bg-[#ebeff5] px-2 py-0.5 text-[11px] text-[#3a2e28]"
                                >
                                  #{tag}
                                </span>
                              ))}
                            </div>
                          </div>
                          {item.revisitDate ? (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold text-[#211915] ${
                                isDemoDateUpcoming(item.revisitDate, todayIso)
                                  ? "bg-[#fff2be]"
                                  : "bg-[#ebeff5]"
                              }`}
                            >
                              <HomeIconCalendar className="h-3 w-3" />
                              <span>{formatDemoRevisitDate(item.revisitDate, todayIso)}</span>
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="min-w-0 bg-[#fdf5e9]/60 p-4 sm:p-5 lg:col-span-5">
              {selectedItem ? (
                <div className="min-w-0 space-y-4">
                  <div className="min-w-0">
                    <p className="sd-font-mono text-[11px] font-semibold tracking-wide text-[#2441d5] uppercase">
                      Sample fixture · not live AI
                    </p>
                    <h3 className="sd-font-display mt-1 text-xl font-extrabold break-words text-[#211915] [overflow-wrap:anywhere]">
                      {selectedItem.title}
                    </h3>
                    <p className="sd-font-mono mt-0.5 text-xs break-all text-[#524640]">
                      {selectedItem.url}
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#211915]/15 bg-white p-3.5">
                    <p className="text-xs font-bold text-[#211915]">Sample summary</p>
                    <p className="mt-1 text-sm leading-relaxed text-[#3a2e28]">
                      {selectedItem.sampleSummary}
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="demo-note-input"
                      className="mb-1.5 flex items-center justify-between text-xs font-bold text-[#211915]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <HomeIconNote className="h-3.5 w-3.5 text-[#6d47b8]" />
                        <span>Personal note (why saved)</span>
                      </span>
                      <span className="sd-font-mono font-normal text-[#524640]">
                        {selectedItem.note.length}/{MAX_DEMO_NOTE_CHARS}
                      </span>
                    </label>
                    <textarea
                      id="demo-note-input"
                      rows={3}
                      maxLength={MAX_DEMO_NOTE_CHARS}
                      value={selectedItem.note}
                      onChange={(e) => handleNoteChange(selectedItem.id, e.target.value)}
                      placeholder="Write a quick note about why you saved this link..."
                      className="w-full rounded-xl border-2 border-[var(--color-border-control)] bg-white p-3 text-sm text-[#211915] placeholder:text-[#524640]/80 hover:border-[var(--color-border-control-hover)] focus:border-[#2441d5]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="demo-revisit-date"
                      className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-[#211915]"
                    >
                      <HomeIconCalendar className="h-3.5 w-3.5 text-[#c24b1c]" />
                      <span>Sample revisit date</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="demo-revisit-date"
                        type="date"
                        value={selectedItem.revisitDate ?? ""}
                        onChange={(e) => handleDateChange(selectedItem.id, e.target.value)}
                        className="min-h-[42px] flex-1 rounded-xl border-2 border-[var(--color-border-control)] bg-white px-3 py-1.5 text-sm text-[#211915] hover:border-[var(--color-border-control-hover)] focus:border-[#2441d5]"
                      />
                      {selectedItem.revisitDate ? (
                        <button
                          type="button"
                          onClick={() => handleDateChange(selectedItem.id, "")}
                          className="min-h-[42px] cursor-pointer rounded-xl border-2 border-[var(--color-border-control)] bg-white px-3 text-xs font-bold text-[#211915] hover:border-[var(--color-ink)] hover:bg-[#ebeff5]"
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border-2 border-dashed border-[#211915]/20 bg-white/70 p-6 text-center">
                  <p className="text-sm font-bold text-[#211915]">
                    No matching sample link selected
                  </p>
                  <p className="mt-1 text-xs text-[#524640]">
                    Adjust your search or filter tabs to view a saved sample link and its details.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
