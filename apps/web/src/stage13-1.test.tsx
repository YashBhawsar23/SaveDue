import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import {
  HOME_CATEGORIES,
  addDaysToIso,
  createHeroSampleResources,
  formatDemoRevisitDate,
  isDemoDateUpcoming,
} from "./components/home/home-data.js";

function mockGuestAuth() {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
}

function mockAuthenticated() {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url = String(input);
    if (url.endsWith("/api/me")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            user: {
              id: "user-alice",
              name: "Alice",
              email: "alice@example.invalid",
              emailVerified: true,
            },
            preferences: { timezone: "UTC", updatedAt: "2026-12-26T00:00:00.000Z" },
            session: {
              id: "sess-1",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  document.body.style.overflow = "";
  document.getElementById("root")?.removeAttribute("inert");
});

describe("Stage 13.1-R — Official interactive homepage", () => {
  it("FIX-S13.1R-06: renders scattered cards non-interactively, organised cards as interactive buttons, and preserves identities across rapid toggle/reverse", () => {
    const fetchSpy = mockGuestAuth();
    const expectedResources = createHeroSampleResources("2026-12-26");
    render(<App />);

    const hero = screen.getByRole("region", {
      name: /You saved it for a reason/i,
    });
    const scatteredNodes = Array.from(hero.querySelectorAll("[data-card-id]"));
    expect(scatteredNodes.length).toBe(expectedResources.length);
    // Scattered preview cards must NOT be dead focusable buttons.
    for (const node of scatteredNodes) {
      expect(node.tagName).toBe("DIV");
      expect(node.getAttribute("role")).toBeNull();
    }
    const scatteredIds = scatteredNodes.map((el) => el.getAttribute("data-card-id"));

    const toggleBtn = within(hero).getByRole("button", { name: "Organise my links" });
    fireEvent.click(toggleBtn);
    expect(
      screen.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeInTheDocument();

    const organisedNodes = Array.from(hero.querySelectorAll("[data-card-id]"));
    for (const node of organisedNodes) {
      expect(node.tagName).toBe("BUTTON");
      expect(node).toHaveAttribute("aria-pressed", "false");
    }
    const organisedIds = organisedNodes.map((el) => el.getAttribute("data-card-id"));
    expect(new Set(organisedIds)).toEqual(new Set(scatteredIds));

    // Group counts match actual displayed cards
    for (const cat of HOME_CATEGORIES) {
      const group = hero.querySelector(`[data-category-group="${cat.id}"]`)!;
      const count = group.querySelectorAll("[data-card-id]").length;
      expect(count).toBe(expectedResources.filter((r) => r.category === cat.id).length);
      expect(group.textContent).toContain(String(count));
    }

    // Select a card in organised view to reveal context disclosure
    const frontendBtn = within(hero).getByRole("button", { name: /Frontend developer opening/i });
    fireEvent.click(frontendBtn);
    expect(frontendBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Sample fixture details/i)).toBeInTheDocument();
    expect(screen.getByText(/Why saved:/i)).toBeInTheDocument();

    // Closing details clears selection
    fireEvent.click(within(hero).getByRole("button", { name: "Close" }));
    expect(screen.queryByText(/Sample fixture details/i)).not.toBeInTheDocument();
    expect(frontendBtn).toHaveAttribute("aria-pressed", "false");

    // Rapid repeated toggles remain consistent and reverse cleanly
    const reverseBtn = within(hero).getByRole("button", { name: "Make a mess again" });
    fireEvent.click(reverseBtn);
    fireEvent.click(within(hero).getByRole("button", { name: "Organise my links" }));
    fireEvent.click(within(hero).getByRole("button", { name: "Make a mess again" }));
    expect(
      screen.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeInTheDocument();
    const backIds = Array.from(hero.querySelectorAll("[data-card-id]")).map((el) =>
      el.getAttribute("data-card-id"),
    );
    expect(backIds).toEqual(scatteredIds);

    // Zero resource/AI/worker/reminder API requests triggered (only normal auth bootstrap)
    const nonAuthCalls = fetchSpy.mock.calls.filter(([u]) => !String(u).endsWith("/api/me"));
    expect(nonAuthCalls).toEqual([]);
  });

  it("supports marquee pause/play toggle with duplicated items hidden from assistive tech", () => {
    mockGuestAuth();
    render(<App />);

    const marquee = screen.getByRole("region", { name: "Example resource categories" });
    expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(1);

    const pauseBtn = within(marquee).getByRole("button", {
      name: "Pause scrolling categories",
    });
    expect(pauseBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pauseBtn);
    expect(
      within(marquee).getByRole("button", { name: "Resume scrolling categories" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("FIX-S13.1R-03: keeps playground selection consistent with filters, empty states, active-filter add, notes/dates persistence, and reset", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T10:00:00"));
    const fetchSpy = mockGuestAuth();
    render(<App />);

    const playground = screen.getByRole("region", { name: /Meet your smarter library/i });

    // Edit note & revisit date on initial item (Frontend developer opening)
    const noteBox = within(playground).getByLabelText(/Personal note/i);
    fireEvent.change(noteBox, { target: { value: "Keep portfolio link ready" } });
    expect(noteBox).toHaveValue("Keep portfolio link ready");

    // Switching category filter must update the detail panel to a matching resource
    fireEvent.click(within(playground).getByRole("button", { name: /^Useful tools\d+$/i }));
    expect(
      within(playground).getByRole("heading", { level: 3, name: "Colour contrast checker" }),
    ).toBeInTheDocument();

    // Switching back restores previously edited note on Frontend developer opening
    fireEvent.click(within(playground).getByRole("button", { name: /^Opportunities\d+$/i }));
    expect(
      within(playground).getByRole("heading", { level: 3, name: "Frontend developer opening" }),
    ).toBeInTheDocument();
    expect(within(playground).getByLabelText(/Personal note/i)).toHaveValue(
      "Keep portfolio link ready",
    );

    // Search for a different resource updates detail panel consistently
    const searchInput = within(playground).getByLabelText("Search sample library");
    fireEvent.click(within(playground).getByRole("button", { name: /^All\s*\d+/i }));
    fireEvent.change(searchInput, { target: { value: "Python" } });
    expect(
      within(playground).getByRole("heading", { level: 3, name: "Learn Python from scratch" }),
    ).toBeInTheDocument();

    // Zero matching results shows BOTH list empty state and detail-panel empty state
    fireEvent.change(searchInput, { target: { value: "zzzz-no-match" } });
    expect(within(playground).getByText("No sample links match your search")).toBeInTheDocument();
    expect(within(playground).getByText("No matching sample link selected")).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: "" } });

    // Setting a PAST date excludes that item from Upcoming count and filter
    fireEvent.click(
      within(playground).getByRole("button", { name: /Frontend developer opening/i }),
    );
    const dateInput = within(playground).getByLabelText(/Sample revisit date/i);
    const initialUpcoming = within(playground)
      .getByRole("button", { name: /^Upcoming\d+/i })
      .textContent?.trim();
    expect(initialUpcoming).toBe("Upcoming4");
    fireEvent.change(dateInput, { target: { value: "2026-12-20" } });
    expect(
      within(playground)
        .getByRole("button", { name: /^Upcoming\d+/i })
        .textContent?.trim(),
    ).toBe("Upcoming3");

    // Adding a sample URL under active Upcoming filter switches cleanly to All so it is visible
    fireEvent.click(within(playground).getByRole("button", { name: /^Upcoming\d+/i }));
    const urlInput = within(playground).getByLabelText("Sample link URL");
    fireEvent.change(urlInput, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(within(playground).getByRole("button", { name: "Add sample" }));
    expect(within(playground).getByRole("alert")).toBeInTheDocument();

    fireEvent.change(urlInput, { target: { value: "https://example.org/new-sample" } });
    fireEvent.click(within(playground).getByRole("button", { name: "Add sample" }));
    expect(within(playground).getByText(/switched filter to All/i)).toBeInTheDocument();
    expect(
      within(playground).getByRole("heading", { level: 3, name: "Saved link from example.org" }),
    ).toBeInTheDocument();

    // Reset restores initial 6 items & Upcoming4
    fireEvent.click(within(playground).getByRole("button", { name: "Reset demo" }));
    expect(within(playground).queryByText(/Saved link from example\.org/i)).not.toBeInTheDocument();
    expect(
      within(playground)
        .getByRole("button", { name: /^Upcoming\d+/i })
        .textContent?.trim(),
    ).toBe("Upcoming4");

    const nonAuthCalls = fetchSpy.mock.calls.filter(([u]) => !String(u).endsWith("/api/me"));
    expect(nonAuthCalls).toEqual([]);
  });

  it("FIX-S13.1R-04 & FIX-S13.1R-05: preserves router history index on section links and hides collapsed FAQ panels from a11y tree", async () => {
    mockAuthenticated();
    const pushSpy = vi.spyOn(window.history, "pushState");
    render(<App />);

    expect((await screen.findAllByRole("link", { name: "Open SaveDue" })).length).toBeGreaterThan(
      0,
    );

    const beforeIdx = (window.history.state as { __srIdx?: number } | null)?.__srIdx;
    const faqNavLink = within(screen.getByRole("navigation", { name: "Primary" })).getByRole(
      "link",
      { name: "FAQ" },
    );
    fireEvent.click(faqNavLink);
    expect(window.location.hash).toBe("#faq");
    expect((window.history.state as { __srIdx?: number } | null)?.__srIdx).toBe(beforeIdx);
    // Homepage fragment click must NOT push duplicate history entries.
    expect(pushSpy).not.toHaveBeenCalled();

    const faq = screen.getByRole("region", { name: /Fair questions/i });
    const qBtn = within(faq).getByRole("button", { name: "Can I import my existing bookmarks?" });
    const panelId = qBtn.getAttribute("aria-controls")!;
    const panel = document.getElementById(panelId)!;

    expect(qBtn).toHaveAttribute("aria-expanded", "false");
    expect(panel).toHaveAttribute("aria-hidden", "true");
    expect(panel).toHaveAttribute("inert");

    fireEvent.click(qBtn);
    expect(qBtn).toHaveAttribute("aria-expanded", "true");
    expect(panel).toHaveAttribute("aria-hidden", "false");
    expect(panel).not.toHaveAttribute("inert");
    expect(within(faq).getByText(/deferred to a future release/i)).toBeVisible();
  });

  it("FIX-S13.1R-07: computes dynamic relative demo dates and excludes past dates from upcoming", () => {
    const today = "2026-12-26";
    expect(addDaysToIso(today, -1)).toBe("2026-12-25");
    expect(addDaysToIso(today, 1)).toBe("2026-12-27");
    expect(isDemoDateUpcoming("2026-12-25", today)).toBe(false);
    expect(isDemoDateUpcoming("2026-12-26", today)).toBe(true);
    expect(isDemoDateUpcoming("2026-12-28", today)).toBe(true);
    expect(isDemoDateUpcoming(null, today)).toBe(false);
    expect(formatDemoRevisitDate("2026-12-25", today)).toBe("Yesterday (past)");
    expect(formatDemoRevisitDate("2026-12-26", today)).toBe("Today");
    expect(formatDemoRevisitDate("2026-12-27", today)).toBe("Tomorrow");
    expect(formatDemoRevisitDate("2026-12-29", today)).toBe("In 3 days");
  });

  it("FIX-S13.1R2-01 & FIX-S13.1R2-03: skip link preserves history index and reduced-motion hides marquee button", () => {
    const origMatchMedia = window.matchMedia;
    let listener: ((event: MediaQueryListEvent) => void) | null = null;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion: reduce"),
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        if (query.includes("prefers-reduced-motion: reduce")) listener = cb;
      },
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      mockGuestAuth();
      const pushSpy = vi.spyOn(window.history, "pushState");
      render(<App />);

      // Reduced-motion mode hides the unnecessary Pause/Play button and duplicate list
      const marquee = screen.getByRole("region", { name: "Example resource categories" });
      expect(
        within(marquee).queryByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
      ).not.toBeInTheDocument();
      expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(0);

      // Runtime preference change back to motion-enabled restores the button
      if (listener) {
        (listener as (e: MediaQueryListEvent) => void)({ matches: false } as MediaQueryListEvent);
      }

      // Skip-link preserves existing history index via replaceState
      const beforeIdx = (window.history.state as { __srIdx?: number } | null)?.__srIdx;
      const skipLink = screen.getByRole("link", { name: "Skip to main content" });
      fireEvent.click(skipLink);
      expect(window.location.hash).toBe("#main-content");
      expect((window.history.state as { __srIdx?: number } | null)?.__srIdx).toBe(beforeIdx);
      expect(pushSpy).not.toHaveBeenCalled();
      expect(document.activeElement?.id).toBe("main-content");
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
