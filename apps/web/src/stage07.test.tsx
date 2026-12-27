import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/LibraryPage.js"),
    import("./pages/PublicPages.js"),
  ]);
});
import { setExpectedAuthContext, type MePayload } from "./api.js";
import {
  deriveClientSearchScope,
  parseLibrarySearchState,
  serializeLibrarySearchState,
} from "./lib/search-params.js";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const SESS_A1 = "sess-a1-11111111";
const SESS_B1 = "sess-b1-33333333";
const RES_1 = "aaaaaaa1-1111-4111-8111-111111111111";
const RES_2 = "aaaaaaa2-2222-4222-8222-222222222222";
const CAT_1 = "ccccccc1-1111-4111-8111-111111111111";
const TAG_1 = "ddddddd1-1111-4111-8111-111111111111";

function mePayload(id: string, name: string, email: string, sessionId: string): MePayload {
  return {
    user: {
      id,
      name,
      email,
      emailVerified: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    preferences: { timezone: "UTC", updatedAt: "2026-01-01T00:00:00.000Z" },
    session: {
      id: sessionId,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    },
  };
}

function makeResource(overrides: Record<string, unknown> = {}) {
  return {
    id: RES_1,
    originalUrl: "https://example.com/one",
    normalisedUrl: "https://example.com/one",
    title: "Alpha Link",
    description: "Desc",
    isFavourite: false,
    status: "active",
    processingStatus: "manual",
    progressStatus: "unreviewed",
    reviewedAt: null,
    completedAt: null,
    activeReminder: null,
    extraction: {
      status: "not_requested",
      errorCode: null,
      errorMessage: null,
      sourceHost: "example.com",
      hasQueryParams: false,
      requiresQueryConsent: false,
      canRequestExtraction: true,
      siteName: null,
      wordCount: null,
      extractedAt: null,
      updatedAt: null,
      title: null,
      description: null,
      language: null,
      readableText: null,
      httpStatus: null,
      requestedAt: null,
      startedAt: null,
    },
    archivedAt: null,
    categoryId: null,
    tagIds: [],
    hasNote: false,
    note: null,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  setExpectedAuthContext(null, 0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  document.getElementById("root")?.removeAttribute("inert");
  document.body.style.overflow = "";
});

describe("Stage 07 URL search-params helpers", () => {
  it("parses valid params, ignores invalid/unknown/cursor params, and round-trips cleanly", () => {
    const parsed = parseLibrarySearchState(
      `?q=owasp&categoryId=${CAT_1}&tagIds=${TAG_1}&status=archived&isFavourite=false&savedFrom=2026-01-01&savedTo=2026-01-31&sort=title-asc&cursor=MUST_DROP&evil=1`,
    );
    expect(parsed).toEqual({
      q: "owasp",
      categoryId: CAT_1,
      tagIds: [TAG_1],
      status: "archived",
      isFavourite: false,
      savedFrom: "2026-01-01",
      savedTo: "2026-01-31",
      sort: "title-asc",
    });
    const qs = serializeLibrarySearchState(parsed);
    expect(qs).not.toContain("cursor=");
    expect(qs).not.toContain("evil=");

    // Reversed dates are normalised away safely instead of crashing.
    expect(parseLibrarySearchState("?savedFrom=2026-05-10&savedTo=2026-05-01")).toMatchObject({
      savedFrom: null,
      savedTo: null,
    });
  });
});

describe("Stage 07 Library search, filters, sorting, isolation & selection safety", () => {
  it("debounces typing (~300ms) with replaceState, sends server-side params, and clears selection on filter change", async () => {
    const seenUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: CAT_1,
                name: "Reading",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.includes("/api/tags?")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: TAG_1,
                name: "security",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.includes("/api/resources?")) {
        seenUrls.push(url);
        if (url.includes("q=nomatch")) {
          return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
        }
        return Promise.resolve(jsonResponse({ items: [makeResource()], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alpha Link");

    // Select Alpha Link before changing filter context.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha Link" }));
    expect(screen.getByText("1 selected", { exact: true })).toBeInTheDocument();

    // Activate fake timers strictly for debounce assertion.
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const initialHistoryLength = window.history.length;
    const searchInput = screen.getByLabelText("Search saved links");
    fireEvent.change(searchInput, { target: { value: "n" } });
    fireEvent.change(searchInput, { target: { value: "no" } });
    fireEvent.change(searchInput, { target: { value: "nomatch" } });

    // Before 300ms elapses, no extra API request fires.
    expect(seenUrls.some((u) => u.includes("q=nomatch"))).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(window.location.search).toBe("?q=nomatch");
    expect(seenUrls.some((u) => u.includes("q=nomatch"))).toBe(true);
    // Flush any TanStack Query scheduler timers queued under fake timers before restoring real timers.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.useRealTimers();

    await screen.findByText("No links match your search or filters", undefined, { timeout: 2500 });
    // Debounced typing replaced history instead of stacking 3 entries.
    expect(window.history.length).toBe(initialHistoryLength);
    // Selection cleared automatically when filter context changed!
    expect(screen.queryByText("1 selected")).not.toBeInTheDocument();

    // Clear search and filters restores default library view.
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
    await screen.findByText("Alpha Link");
    expect(window.location.search).toBe("");
  });

  it("switches to server-side view shortcuts, sort, and shows distinct error/retry + load-more error states", async () => {
    const loadMoreFailGate = { active: true };
    const seenQueries: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        seenQueries.push(url);
        if (url.includes("cursor=c2")) {
          if (loadMoreFailGate.active) {
            return Promise.resolve(
              jsonResponse({ error: { code: "SERVICE_UNAVAILABLE", message: "Busy" } }, 503),
            );
          }
          return Promise.resolve(
            jsonResponse({
              items: [makeResource({ id: RES_2, title: "Page 2 Link" })],
              nextCursor: null,
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({ items: [makeResource({ title: "Page 1 Link" })], nextCursor: "c2" }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Page 1 Link");

    // Load-more error shows honest retry control while preserving page 1.
    // TanStack Query retries 503 once after 1000ms backoff before surfacing error.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Could not load more", undefined, { timeout: 4000 });
    expect(screen.getByText("Page 1 Link")).toBeInTheDocument();
    loadMoreFailGate.active = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry loading more" }));
    await screen.findByText("Page 2 Link");

    // Clicking server-side Favourites shortcut sends isFavourite=true & resets cursor.
    fireEvent.click(screen.getByRole("button", { name: "Favourites", exact: true }));
    await waitFor(() => expect(seenQueries.some((u) => u.includes("isFavourite=true"))).toBe(true));

    // Changing sort sends sort=title-asc.
    fireEvent.change(screen.getByLabelText("Sort links"), { target: { value: "title-asc" } });
    await waitFor(() => expect(seenQueries.some((u) => u.includes("sort=title-asc"))).toBe(true));
  });

  it("prevents stale search response from overwriting newer query results in the same account", async () => {
    const staleSearch = deferred<Response>();

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        if (url.includes("q=slow")) {
          return staleSearch.promise;
        }
        return Promise.resolve(
          jsonResponse({
            items: [makeResource({ id: RES_1, title: "Alice Fast Link" })],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);
    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=slow");
    render(<App />);

    // Submit a newer search while "slow" is still in flight.
    const input = await screen.findByLabelText("Search saved links");
    fireEvent.change(input, { target: { value: "fast" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Alice Fast Link");

    // Resolve stale "slow" response AFTER "fast" rendered — must NOT overwrite "fast"!
    await act(async () => {
      staleSearch.resolve(
        jsonResponse({
          items: [makeResource({ id: RES_2, title: "STALE SLOW RESULT" })],
          nextCursor: null,
        }),
      );
    });
    expect(screen.getByText("Alice Fast Link")).toBeInTheDocument();
    expect(screen.queryByText("STALE SLOW RESULT")).not.toBeInTheDocument();
  });

  it("isolates Alice's search URL, pending response, and Back-history entry from Bob after sign-out/sign-in", async () => {
    const alicePending = deferred<Response>();
    let activeUser: "alice" | "bob" | "none" = "alice";
    const bobResourceUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        if (activeUser === "none") {
          return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
        }
        return Promise.resolve(
          jsonResponse(
            activeUser === "alice"
              ? mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)
              : mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1),
          ),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        if (activeUser === "bob") {
          bobResourceUrls.push(url);
          return Promise.resolve(
            jsonResponse({
              items: [makeResource({ id: RES_2, title: "Bob Private Link" })],
              nextCursor: null,
            }),
          );
        }
        if (url.includes("q=AliceConfidential")) {
          return alicePending.promise;
        }
        return Promise.resolve(
          jsonResponse({ items: [makeResource({ title: "Alice Link" })], nextCursor: null }),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        activeUser = "none";
        return Promise.resolve(jsonResponse({ success: true }));
      }
      if (url.endsWith("/api/auth/sign-in/email")) {
        activeUser = "bob";
        return Promise.resolve(jsonResponse({ token: "ok" }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);
    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app");
    render(<App />);
    await screen.findByText("Alice Link");

    // 1. Alice submits a confidential search (kept pending)
    const searchInput = screen.getByLabelText("Search saved links");
    fireEvent.change(searchInput, { target: { value: "AliceConfidential" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(window.location.search).toBe("?q=AliceConfidential"));

    // 2. Sign out Alice and sign in as Bob in the same mounted app
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    expect(window.location.search).not.toContain("AliceConfidential");

    fireEvent.change(screen.getByLabelText(/Email address/), {
      target: { value: "bob@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/), {
      target: { value: "valid-passphrase-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await screen.findByText("Bob Private Link");

    // 3. Resolve Alice's stale pending search — must NOT leak into Bob's UI
    await act(async () => {
      alicePending.resolve(
        jsonResponse({
          items: [makeResource({ id: RES_1, title: "ALICE SECRET RESULT" })],
          nextCursor: null,
        }),
      );
    });
    expect(screen.getByText("Bob Private Link")).toBeInTheDocument();
    expect(screen.queryByText("ALICE SECRET RESULT")).not.toBeInTheDocument();

    // 4. Simulate browser Back landing on Alice's prior history entry (`__srScope: aliceScope`)
    await act(async () => {
      window.history.pushState(
        { __srIdx: 0, __srScope: aliceScope },
        "",
        "/app?q=AliceConfidential",
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.getByLabelText("Search saved links")).toHaveValue("");
    expect(screen.getByText("Bob Private Link")).toBeInTheDocument();
    expect(bobResourceUrls.some((u) => u.includes("AliceConfidential"))).toBe(false);
  });

  it("enforces tag filter limit (20 max), preserves valid selections, and rejects invalid dates without discarding filters", async () => {
    const tags = Array.from({ length: 21 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      name: `tag-${i + 1}`,
      version: 1,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    }));
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);

    // parseLibrarySearchState must NOT silently discard all 20 valid tags on a 21-tag URL.
    const parsed21 = parseLibrarySearchState(`?tagIds=${tags.map((t) => t.id).join(",")}`);
    expect(parsed21.tagIds).toHaveLength(20);

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: tags, nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        return Promise.resolve(jsonResponse({ items: [makeResource()], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const first19 = tags.slice(0, 19).map((t) => t.id);
    window.history.replaceState(
      { __srIdx: 0, __srScope: aliceScope },
      "",
      `/app?tagIds=${first19.join(",")}`,
    );
    render(<App />);
    await screen.findByText("Alpha Link");

    fireEvent.click(screen.getAllByRole("button", { name: /Filters/ })[0]!);
    expect(screen.getByRole("checkbox", { name: "tag-20" })).not.toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "tag-21" })).not.toBeDisabled();

    // Select 20th tag -> 21st becomes disabled with accessible status feedback; checked remain enabled.
    fireEvent.click(screen.getByRole("checkbox", { name: "tag-20" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "tag-21" })).toBeDisabled());
    expect(screen.getByText(/Maximum of 20 tags selected/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "tag-20" })).not.toBeDisabled();

    // Unchecking tag-20 re-enables tag-21.
    fireEvent.click(screen.getByRole("checkbox", { name: "tag-20" }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "tag-21" })).not.toBeDisabled(),
    );

    // Out-of-range date shows inline alert and preserves user input without altering URL.
    const savedFrom = screen.getByLabelText("Saved from");
    fireEvent.change(savedFrom, { target: { value: "2101-01-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/1970-01-01 and 2100-12-31/);
    expect(savedFrom).toHaveValue("2101-01-01");
    expect(window.location.search).not.toContain("savedFrom=2101-01-01");
  });

  it("cancels pending debounce on Back/Forward and suppresses submit during IME composition", async () => {
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);
    const seenUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        seenUrls.push(url);
        return Promise.resolve(jsonResponse({ items: [makeResource()], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=historyOne");
    render(<App />);
    await screen.findByText("Alpha Link");

    vi.useFakeTimers({ shouldAdvanceTime: false });
    const searchInput = screen.getByLabelText("Search saved links");

    // Start typing "staleTyping", then immediately simulate Back to ?q=historyTwo before 300ms.
    fireEvent.change(searchInput, { target: { value: "staleTyping" } });
    await act(async () => {
      window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=historyTwo");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(window.location.search).toBe("?q=historyTwo");
    expect(seenUrls.some((u) => u.includes("staleTyping"))).toBe(false);

    // IME composition: Enter while composing must NOT submit; compositionEnd triggers ONE search.
    const countBeforeIme = seenUrls.length;
    fireEvent.compositionStart(searchInput);
    fireEvent.change(searchInput, { target: { value: "にほん" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(seenUrls.length).toBe(countBeforeIme);

    fireEvent.compositionEnd(searchInput, { target: { value: "日本語" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(window.location.search).toBe(`?q=${encodeURIComponent("日本語")}`);
    expect(seenUrls.filter((u) => u.includes(encodeURIComponent("日本語"))).length).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.useRealTimers();
  });

  it("invalidates cached resource search variants immediately after renaming a tag", async () => {
    let tagName = "old-tag";
    let tagVersion = 1;
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/tags?") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: TAG_1,
                name: tagName,
                version: tagVersion,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.endsWith(`/api/tags/${TAG_1}`) && method === "PATCH") {
        tagName = "new-tag";
        tagVersion = 2;
        return Promise.resolve(
          jsonResponse({
            id: TAG_1,
            name: tagName,
            version: tagVersion,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-02T00:00:00Z",
          }),
        );
      }
      if (url.includes("/api/resources?")) {
        const parsed = new URL(url, "http://localhost");
        const q = parsed.searchParams.get("q") ?? "";
        if (q === tagName || q === "") {
          return Promise.resolve(
            jsonResponse({
              items: [makeResource({ title: "Tagged Resource", tagIds: [TAG_1] })],
              nextCursor: null,
            }),
          );
        }
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=old-tag");
    render(<App />);
    await screen.findByText("Tagged Resource");

    // Navigate to Tags and rename old-tag -> new-tag
    fireEvent.click(screen.getByRole("link", { name: "Tags" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rename old-tag" }));
    fireEvent.change(screen.getByLabelText("New name for old-tag"), {
      target: { value: "new-tag" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("new-tag", { exact: true });

    // Return to previously cached ?q=old-tag search — must immediately show no match (no stale hit)
    await act(async () => {
      window.history.pushState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=old-tag");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByText("No links match your search or filters");

    // Search new-tag -> immediately matches
    fireEvent.change(screen.getByLabelText("Search saved links"), { target: { value: "new-tag" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Tagged Resource");
  });

  it("clears filtered Library URL across tabs when BroadcastChannel signals account switch", async () => {
    let activeUser: "alice" | "bob" = "alice";
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(
            activeUser === "alice"
              ? mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)
              : mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1),
          ),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              makeResource({
                id: activeUser === "bob" ? RES_2 : RES_1,
                title: activeUser === "bob" ? "Bob Tab Link" : "Alice Tab Link",
              }),
            ],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app?q=AliceTabSecret");
    render(<App />);
    await screen.findByText("Alice Tab Link");

    // Simulate another tab signing in as Bob via BroadcastChannel
    activeUser = "bob";
    const sender = new BroadcastChannel("savedue-auth-events");
    await act(async () => {
      sender.postMessage({ type: "signed-in", at: Date.now() });
    });
    sender.close();

    // Tab 1 clears Alice's private query string immediately on redirect/transition
    await waitFor(() => expect(window.location.search).not.toContain("AliceTabSecret"));
  });

  it("strips private Library search query strings from sign-in returnTo redirect URLs", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app?q=private-medical-note");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    expect(window.location.search).not.toContain("private-medical-note");
    expect(window.location.search).toBe("?returnTo=%2Fapp");
  });
});

describe("Stage 07-R2 dirty-navigation history scope preservation", () => {
  function setupBobDirtySavePage(onResourceUrl: (url: string) => void) {
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);
    const bobScope = deriveClientSearchScope(BOB_ID, SESS_B1);
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1)),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        onResourceUrl(url);
        return Promise.resolve(
          jsonResponse({
            items: [makeResource({ id: RES_2, title: "Bob Link" })],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    window.history.replaceState({ __srIdx: 0, __srScope: bobScope }, "", "/app/resources/new");
    return { aliceScope, bobScope };
  }

  async function makeSaveFormDirty() {
    const urlInput = await screen.findByLabelText(/Link URL/);
    fireEvent.change(urlInput, { target: { value: "https://bob-draft.example.com" } });
    return urlInput;
  }

  it("does not reassign Bob's scope to Alice's search entry with missing history index on dirty confirm", async () => {
    const bobUrls: string[] = [];
    const { aliceScope } = setupBobDirtySavePage((u) => bobUrls.push(u));
    render(<App />);
    await makeSaveFormDirty();

    // Popstate lands on Alice's entry with NO __srIdx (triggers fallback branch in router.tsx).
    await act(async () => {
      window.history.pushState({ __srScope: aliceScope }, "", "/app?q=AliceSecretMissingIdx");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });
    fireEvent.click(screen.getByRole("button", { name: /Discard/i }));

    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(bobUrls.some((u) => u.includes("AliceSecretMissingIdx"))).toBe(false);
    expect(screen.getByLabelText("Search saved links")).toHaveValue("");
  });

  it("does not reassign Bob's scope to Alice's search entry with duplicate history index on dirty confirm", async () => {
    const bobUrls: string[] = [];
    const { aliceScope } = setupBobDirtySavePage((u) => bobUrls.push(u));
    render(<App />);
    await makeSaveFormDirty();

    // Popstate lands on Alice's entry with __srIdx: 0 (same as Bob's prevIdx, triggers fallback).
    await act(async () => {
      window.history.pushState(
        { __srIdx: 0, __srScope: aliceScope },
        "",
        "/app?q=AliceSecretDupIdx",
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });
    fireEvent.click(screen.getByRole("button", { name: /Discard/i }));

    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(bobUrls.some((u) => u.includes("AliceSecretDupIdx"))).toBe(false);
    expect(screen.getByLabelText("Search saved links")).toHaveValue("");
  });

  it("keeps unassociated search entry unassociated (fail-closed) on dirty confirm with missing index", async () => {
    const bobUrls: string[] = [];
    setupBobDirtySavePage((u) => bobUrls.push(u));
    render(<App />);
    await makeSaveFormDirty();

    await act(async () => {
      window.history.pushState(null, "", "/app?q=UnassociatedSecret");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });
    fireEvent.click(screen.getByRole("button", { name: /Discard/i }));

    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(bobUrls.some((u) => u.includes("UnassociatedSecret"))).toBe(false);
    expect(screen.getByLabelText("Search saved links")).toHaveValue("");
  });

  it("preserves dirty page's own scope when cancelling dirty navigation to a foreign entry", async () => {
    const bobUrls: string[] = [];
    const { aliceScope, bobScope } = setupBobDirtySavePage((u) => bobUrls.push(u));
    render(<App />);
    await makeSaveFormDirty();

    await act(async () => {
      window.history.pushState({ __srScope: aliceScope }, "", "/app?q=AliceCancelSecret");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });
    fireEvent.click(screen.getByRole("button", { name: /Stay|Keep editing|Cancel/i }));

    expect(window.location.pathname).toBe("/app/resources/new");
    expect((window.history.state as { __srScope?: string } | null)?.__srScope).toBe(bobScope);
    expect(bobUrls.some((u) => u.includes("AliceCancelSecret"))).toBe(false);
  });

  it("restores valid same-session search entry with missing history index on dirty confirm", async () => {
    const bobUrls: string[] = [];
    const { bobScope } = setupBobDirtySavePage((u) => bobUrls.push(u));
    render(<App />);
    await makeSaveFormDirty();

    await act(async () => {
      window.history.pushState({ __srScope: bobScope }, "", "/app?q=BobOwnQuery");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });
    fireEvent.click(screen.getByRole("button", { name: /Discard/i }));

    await waitFor(() => expect(window.location.pathname).toBe("/app"));
    await waitFor(() => expect(window.location.search).toBe("?q=BobOwnQuery"));
    await waitFor(() => expect(bobUrls.some((u) => u.includes("q=BobOwnQuery"))).toBe(true));
    expect(screen.getByLabelText("Search saved links")).toHaveValue("BobOwnQuery");
  });

  it("clears pending dirty confirmation and blocks stale search when account changes mid-prompt", async () => {
    let activeUser: "alice" | "bob" = "alice";
    const bobUrls: string[] = [];
    const aliceScope = deriveClientSearchScope(ALICE_ID, SESS_A1);

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(
            activeUser === "alice"
              ? mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)
              : mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1),
          ),
        );
      }
      if (url.includes("/api/categories?") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        if (activeUser === "bob") bobUrls.push(url);
        return Promise.resolve(
          jsonResponse({
            items: [makeResource({ id: RES_2, title: "Bob Link" })],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState({ __srIdx: 0, __srScope: aliceScope }, "", "/app/resources/new");
    render(<App />);
    await makeSaveFormDirty();

    // Open dirty confirmation pointing at Alice's search entry (missing index).
    await act(async () => {
      window.history.pushState({ __srScope: aliceScope }, "", "/app?q=AlicePendingSwitch");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByRole("dialog", { name: /Discard unsaved changes\?/i });

    // Simulate cross-tab account switch to Bob while the dialog is pending.
    activeUser = "bob";
    const sender = new BroadcastChannel("savedue-auth-events");
    await act(async () => {
      sender.postMessage({ type: "signed-in", at: Date.now() });
    });
    sender.close();

    // Pending confirmation must be cleared and Alice's query must never be sent as Bob.
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: /Discard unsaved changes\?/i }),
      ).not.toBeInTheDocument(),
    );
    expect(bobUrls.some((u) => u.includes("AlicePendingSwitch"))).toBe(false);
    expect(window.location.search).not.toContain("AlicePendingSwitch");
  });
});
