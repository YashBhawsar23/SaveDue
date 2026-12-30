import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import {
  HOME_CATEGORIES,
  addDaysToIso,
  createHeroSampleResources,
  formatDemoRevisitDate,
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

describe("Homepage visual refinement and content simplification", () => {
  it("renders hero cards purely illustratively in both states, removes hero badge/status text, and preserves organise/reverse toggle", () => {
    const fetchSpy = mockGuestAuth();
    const expectedResources = createHeroSampleResources("2026-12-26");
    render(<App />);

    const hero = screen.getByRole("region", { name: /You saved it for a reason/i });

    // Removed badge and decorative status labels must be absent.
    expect(screen.queryByText(/Your internet, organised\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Your link library, with context/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Interactive example/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Scattered view/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Click any link for context/i)).not.toBeInTheDocument();

    const scatteredNodes = Array.from(hero.querySelectorAll("[data-card-id]"));
    expect(scatteredNodes.length).toBe(expectedResources.length);
    for (const node of scatteredNodes) {
      expect(node.tagName).toBe("DIV");
      expect(node.getAttribute("role")).toBeNull();
    }
    const scatteredIds = scatteredNodes.map((el) => el.getAttribute("data-card-id"));

    // Toggle to organised state: cards remain non-interactive illustrative divs.
    fireEvent.click(within(hero).getByRole("button", { name: "Organise my links" }));
    expect(
      screen.getByRole("heading", { level: 1, name: /There\. Everything has a home\./i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your link library, with context/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Click any card below/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Click any link for context/i)).not.toBeInTheDocument();

    const organisedNodes = Array.from(hero.querySelectorAll("[data-card-id]"));
    for (const node of organisedNodes) {
      expect(node.tagName).toBe("DIV");
      expect(node.getAttribute("role")).toBeNull();
      expect(node.getAttribute("aria-pressed")).toBeNull();
      fireEvent.click(node);
    }
    expect(screen.queryByText(/Sample fixture details/i)).not.toBeInTheDocument();

    const organisedIds = organisedNodes.map((el) => el.getAttribute("data-card-id"));
    expect(new Set(organisedIds)).toEqual(new Set(scatteredIds));

    // Group counts match displayed cards.
    for (const cat of HOME_CATEGORIES) {
      const group = hero.querySelector(`[data-category-group="${cat.id}"]`)!;
      const count = group.querySelectorAll("[data-card-id]").length;
      expect(count).toBe(expectedResources.filter((r) => r.category === cat.id).length);
      expect(group.textContent).toContain(String(count));
    }

    // Reverse cleanly and verify rapid toggles stay consistent.
    fireEvent.click(within(hero).getByRole("button", { name: "Make a mess again" }));
    fireEvent.click(within(hero).getByRole("button", { name: "Organise my links" }));
    fireEvent.click(within(hero).getByRole("button", { name: "Make a mess again" }));
    expect(
      screen.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeInTheDocument();
    const backIds = Array.from(hero.querySelectorAll("[data-card-id]")).map((el) =>
      el.getAttribute("data-card-id"),
    );
    expect(backIds).toEqual(scatteredIds);

    // Zero resource/AI/worker/reminder API calls triggered.
    const nonAuthCalls = fetchSpy.mock.calls.filter(([u]) => !String(u).endsWith("/api/me"));
    expect(nonAuthCalls).toEqual([]);
  });

  it("renders continuous marquee without Play/Pause controls and hides duplicated items from assistive tech", () => {
    mockGuestAuth();
    render(<App />);

    const marquee = screen.getByRole("region", { name: "Example resource categories" });
    expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(1);
    expect(
      within(marquee).queryByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
    ).not.toBeInTheDocument();
    expect(marquee.querySelectorAll("button")).toHaveLength(0);
  });

  it("removes playground and comparison sections, obsolete anchors, padded step numbers, and old copy", () => {
    mockGuestAuth();
    render(<App />);

    // Removed sections and descriptions.
    expect(screen.queryByText(/Meet your smarter library/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Good links deserve a second look/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/From a scattered link to an actionable resource/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/The story behind SaveDue/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/SaveDue is built as a private resource library/i),
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/row-level security/i);
    expect(document.body.textContent).not.toMatch(/Account-specific isolation/i);

    // No obsolete #playground or #compare anchors anywhere.
    expect(document.querySelector('a[href="#playground"]')).toBeNull();
    expect(document.querySelector('a[href="#compare"]')).toBeNull();
    expect(document.getElementById("playground")).toBeNull();
    expect(document.getElementById("compare")).toBeNull();

    // Workflow uses unpadded 1, 2, 3, 4 numbering.
    const workflow = document.getElementById("how-it-works")!;
    const stepNumbers = Array.from(workflow.querySelectorAll("article span.sd-font-mono")).map(
      (el) => el.textContent?.trim(),
    );
    expect(stepNumbers).toEqual(["1", "2", "3", "4"]);

    // Privacy cards use exact simplified copy.
    expect(screen.getByRole("heading", { level: 3, name: "Your library is yours" })).toBeVisible();
    expect(
      screen.getByText(
        "Your saved links, notes and reminders belong to your account. Other users cannot view or change them.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 3, name: "Private notes stay private" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Add personal notes to remember why you saved something. Your notes are never sent to AI for link analysis.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 3, name: "AI is always your choice" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Turn on AI suggestions whenever you want. They never overwrite your own edits, and you can always save links without AI.",
      ),
    ).toBeVisible();

    // Single final CTA placed immediately before footer with exact copy.
    const ctaHeadings = screen.getAllByRole("heading", {
      name: "Still sending links to yourself?",
    });
    expect(ctaHeadings).toHaveLength(1);
    expect(screen.getByText("Give your saved links a proper home.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Start saving smarter" })).toHaveAttribute(
      "href",
      "/register",
    );
    const main = document.getElementById("main-content")!;
    const lastSection = main.lastElementChild!;
    expect(lastSection.contains(ctaHeadings[0]!)).toBe(true);
  });

  it("renders creator social links with exact approved URLs and no visible phone number", () => {
    mockGuestAuth();
    render(<App />);

    const instagram = screen.getByRole("link", { name: /Instagram/i });
    expect(instagram).toHaveAttribute("href", "https://www.instagram.com/_yashbhawsar/");
    expect(instagram).toHaveAttribute("target", "_blank");
    expect(instagram).toHaveAttribute("rel", "noopener noreferrer");

    const linkedin = screen.getByRole("link", { name: /LinkedIn/i });
    expect(linkedin).toHaveAttribute("href", "https://www.linkedin.com/in/yash-bhawsar97/");
    expect(linkedin).toHaveAttribute("target", "_blank");
    expect(linkedin).toHaveAttribute("rel", "noopener noreferrer");

    const whatsapp = screen.getByRole("link", { name: /WhatsApp/i });
    expect(whatsapp).toHaveAttribute(
      "href",
      "https://wa.me/918319557392?text=Hi%20Yash%2C%20I%20came%20across%20SaveDue%20and%20would%20like%20to%20connect%20with%20you.",
    );
    expect(whatsapp).toHaveAttribute("target", "_blank");
    expect(whatsapp).toHaveAttribute("rel", "noopener noreferrer");
    expect(document.body.textContent).not.toContain("8319557392");
    expect(document.body.textContent).not.toContain("918319557392");
  });

  it("starts with all FAQ items collapsed, updates privacy answer, preserves history index on section links, and keeps authenticated CTA", async () => {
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
    expect(pushSpy).not.toHaveBeenCalled();

    const faq = screen.getByRole("region", { name: /Fair questions/i });
    const triggers = within(faq).getAllByRole("button");
    expect(triggers.length).toBeGreaterThanOrEqual(5);
    for (const btn of triggers) {
      expect(btn).toHaveAttribute("aria-expanded", "false");
      const panel = document.getElementById(btn.getAttribute("aria-controls")!)!;
      expect(panel).toHaveAttribute("aria-hidden", "true");
      expect(panel).toHaveAttribute("inert");
    }

    // Expand and collapse the privacy FAQ with exact non-technical answer.
    const privacyBtn = within(faq).getByRole("button", { name: "Who can see my saved links?" });
    fireEvent.click(privacyBtn);
    expect(privacyBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      within(faq).getByText(
        "Your saved links and personal notes are private to your account. Other SaveDue users cannot view or change them.",
      ),
    ).toBeVisible();
    fireEvent.click(privacyBtn);
    expect(privacyBtn).toHaveAttribute("aria-expanded", "false");

    // Verify public-launch FAQ wording omits private-testing, dev-stage, and internal jargon.
    expect(
      within(faq).getByText("Quick, honest answers about how SaveDue works and what to expect."),
    ).toBeInTheDocument();
    for (const q of [
      "Can I add personal notes?",
      "How do revisit reminders work?",
      "What happens if a webpage cannot be analysed?",
      "Can I import my existing bookmarks?",
      "Is SaveDue free to use?",
    ]) {
      fireEvent.click(within(faq).getByRole("button", { name: q }));
    }
    const faqText = faq.textContent ?? "";
    expect(faqText).toContain(
      "Not currently. Browser bookmark import and data export (such as CSV or JSON) are not available in SaveDue at this time.",
    );
    expect(faqText).toContain("SaveDue is currently free to use with no paid plan.");
    expect(faqText).not.toMatch(
      /private testing|deferred to a future release|later release stage|dashboard preview payloads|email transport availability|heavily client-rendered|what is planned next/i,
    );
  });

  it("computes dynamic relative dates cleanly for organised hero cards", () => {
    const today = "2026-12-26";
    expect(addDaysToIso(today, -1)).toBe("2026-12-25");
    expect(addDaysToIso(today, 1)).toBe("2026-12-27");
    expect(formatDemoRevisitDate("2026-12-25", today)).toBe("Yesterday (past)");
    expect(formatDemoRevisitDate("2026-12-26", today)).toBe("Today");
    expect(formatDemoRevisitDate("2026-12-27", today)).toBe("Tomorrow");
    expect(formatDemoRevisitDate("2026-12-29", today)).toBe("In 3 days");
  });

  it("preserves skip-link history integrity and adapts marquee duplicate list on runtime reduced-motion changes", () => {
    const origMatchMedia = window.matchMedia;
    let reducedMotionMatches = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    window.matchMedia = vi.fn().mockImplementation((query: string) => {
      const isReducedMotion = query.includes("prefers-reduced-motion: reduce");
      return {
        get matches() {
          return isReducedMotion ? reducedMotionMatches : false;
        },
        media: query,
        onchange: null,
        addEventListener: (type: string, cb: (event: MediaQueryListEvent) => void) => {
          if (isReducedMotion && type === "change") listeners.add(cb);
        },
        removeEventListener: (type: string, cb: (event: MediaQueryListEvent) => void) => {
          if (isReducedMotion && type === "change") listeners.delete(cb);
        },
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
    });

    try {
      mockGuestAuth();
      const pushSpy = vi.spyOn(window.history, "pushState");
      render(<App />);

      const marquee = screen.getByRole("region", { name: "Example resource categories" });
      expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(0);
      expect(
        within(marquee).queryByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
      ).not.toBeInTheDocument();

      // Runtime preference change back to motion-enabled restores the duplicate loop list without playback controls.
      expect(listeners.size).toBeGreaterThan(0);
      act(() => {
        reducedMotionMatches = false;
        for (const cb of listeners) {
          cb({ matches: false } as MediaQueryListEvent);
        }
      });
      expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(1);
      expect(
        within(marquee).queryByRole("button", { name: /Pause scrolling|Resume scrolling/i }),
      ).not.toBeInTheDocument();

      // Runtime preference change back to reduced motion hides the duplicate list again.
      act(() => {
        reducedMotionMatches = true;
        for (const cb of listeners) {
          cb({ matches: true } as MediaQueryListEvent);
        }
      });
      expect(marquee.querySelectorAll('ul[aria-hidden="true"]').length).toBe(0);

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
