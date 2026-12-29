import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import {
  isQuickSaveAutoOpenEligible,
  isQuickSaveSuppressedRoute,
} from "./components/quick-save/quick-save-context.js";

const ALICE_ME = {
  user: {
    id: "user-alice-qs",
    name: "Alice Quick",
    email: "alice@example.invalid",
    emailVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  session: {
    id: "sess-alice-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  preferences: {
    timezone: "UTC",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  isOwner: false,
};

const BOB_ME = {
  user: {
    id: "user-bob-qs",
    name: "Bob Quick",
    email: "bob@example.invalid",
    emailVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  session: {
    id: "sess-bob-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  preferences: {
    timezone: "UTC",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  isOwner: false,
};

function makeResourceDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: "res-qs-001",
    originalUrl: "https://example.com/article",
    normalisedUrl: "https://example.com/article",
    title: null,
    description: null,
    note: null,
    isFavourite: false,
    status: "active",
    progressStatus: "unreviewed",
    reviewedAt: null,
    completedAt: null,
    processingStatus: "manual",
    archivedAt: null,
    categoryId: null,
    tagIds: [],
    hasNote: false,
    version: 1,
    createdAt: "2026-12-29T05:00:00.000Z",
    updatedAt: "2026-12-29T05:00:00.000Z",
    extraction: {
      status: "queued",
      errorCode: null,
      errorMessage: null,
      sourceHost: "example.com",
      hasQueryParams: false,
      requiresQueryConsent: false,
      canRequestExtraction: false,
      siteName: null,
      wordCount: null,
      extractedAt: null,
      updatedAt: "2026-12-29T05:00:00.000Z",
      title: null,
      description: null,
      language: null,
      readableText: null,
      httpStatus: null,
      requestedAt: null,
      startedAt: null,
    },
    activeReminder: null,
    ...overrides,
  };
}

function mockJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildDefaultFetch(
  options: {
    me?: () => Response | Promise<Response>;
    create?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  } = {},
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/me")) {
      return options.me ? options.me() : mockJson(ALICE_ME);
    }
    if (url.includes("/api/notifications/unread-count")) {
      return mockJson({ unreadCount: 0 });
    }
    if (url.includes("/api/dashboard")) {
      return mockJson({
        counts: {
          inbox: 0,
          active: 0,
          favourites: 0,
          archived: 0,
          overdueReminders: 0,
          upcomingReminders: 0,
          unreadNotifications: 0,
        },
        recentSaves: [],
        overdueReminders: [],
        upcomingReminders: [],
        recentNotifications: [],
        categories: [],
        processingSummary: {
          extractingCount: 0,
          enrichingCount: 0,
          failedExtractionCount: 0,
          failedEnrichmentCount: 0,
        },
      });
    }
    if (url.includes("/api/resources") && method === "POST") {
      return options.create ? options.create(url, init) : mockJson(makeResourceDetail(), 201);
    }
    if (url.includes("/api/resources") && method === "GET") {
      return mockJson({ items: [], nextCursor: null });
    }
    if (url.includes("/api/categories") || url.includes("/api/tags")) {
      return mockJson({ items: [], nextCursor: null });
    }
    if (url.includes("/api/auth/sign-out")) {
      return mockJson({ status: true });
    }
    return mockJson({}, 404);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  document.documentElement.style.removeProperty("--sd-toast-bottom");
});

describe("Quick Save route eligibility rules", () => {
  it("allows root homepage and regular workspace routes while suppressing auth and dedicated form routes", () => {
    expect(isQuickSaveSuppressedRoute("/")).toBe(false);
    expect(isQuickSaveAutoOpenEligible("/")).toBe(true);
    expect(isQuickSaveAutoOpenEligible("/app")).toBe(true);
    expect(isQuickSaveAutoOpenEligible("/app/dashboard")).toBe(true);
    expect(isQuickSaveAutoOpenEligible("/app/resources/abc-123")).toBe(true);
    expect(isQuickSaveAutoOpenEligible("/settings/profile")).toBe(true);
    expect(isQuickSaveAutoOpenEligible("/privacy")).toBe(true);

    for (const suppressed of [
      "/sign-in",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/verify-email",
      "/verify-email-pending",
      "/account-deleted",
      "/unsubscribe",
      "/settings/delete-account",
      "/app/resources/new",
      "/app/resources/abc-123/edit",
    ]) {
      expect(isQuickSaveSuppressedRoute(suppressed), suppressed).toBe(true);
      expect(isQuickSaveAutoOpenEligible(suppressed), suppressed).toBe(false);
    }
  });
});

describe("Floating Quick Save panel lifecycle, creation, privacy, and session safety", () => {
  it("auto-opens once on authenticated homepage load under StrictMode without stealing focus or writing storage", async () => {
    const fetchSpy = buildDefaultFetch();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchSpy);
    window.history.replaceState(null, "", "/");

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    expect(panel).toBeInTheDocument();
    expect(screen.getAllByTestId("floating-quick-save-expanded")).toHaveLength(1);
    expect(
      within(panel).getByRole("heading", { level: 2, name: "Quick save" }),
    ).toBeInTheDocument();

    const urlInput = within(panel).getByLabelText(/Link URL/i);
    // Non-modal: must not steal focus automatically on initial appearance.
    expect(document.activeElement).not.toBe(urlInput);
    expect(document.body.style.overflow).not.toBe("hidden");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // No extra API calls merely from opening the panel (only /api/me on `/`).
    const urls = fetchSpy.mock.calls.map(([u]) => String(u));
    expect(urls.filter((u) => u.includes("/api/resources"))).toHaveLength(0);
  });

  it("never renders for unauthenticated visitors and does not auto-open after fresh sign-in", async () => {
    let authed = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/me")) {
          return authed ? mockJson(ALICE_ME) : new Response(null, { status: 401 });
        }
        if (url.includes("/api/auth/sign-in/email") && init?.method === "POST") {
          authed = true;
          return mockJson({ user: ALICE_ME.user });
        }
        if (url.includes("/api/notifications/unread-count")) {
          return mockJson({ unreadCount: 0 });
        }
        if (url.includes("/api/dashboard")) {
          return mockJson({
            counts: {
              inbox: 0,
              active: 0,
              favourites: 0,
              archived: 0,
              overdueReminders: 0,
              upcomingReminders: 0,
              unreadNotifications: 0,
            },
            recentSaves: [],
            overdueReminders: [],
            upcomingReminders: [],
            recentNotifications: [],
            categories: [],
            processingSummary: {
              extractingCount: 0,
              enrichingCount: 0,
              failedExtractionCount: 0,
              failedEnrichmentCount: 0,
            },
          });
        }
        return mockJson({ items: [], nextCursor: null });
      }),
    );

    window.history.replaceState(null, "", "/sign-in");
    render(<App />);

    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    expect(screen.queryByTestId("floating-quick-save-expanded")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-quick-save-collapsed")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "alice@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/), {
      target: { value: "maple river lantern" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    // Fresh sign-in makes the collapsed Quick Save button available without interrupting flow.
    expect(await screen.findByTestId("floating-quick-save-collapsed")).toBeInTheDocument();
    expect(screen.queryByTestId("floating-quick-save-expanded")).not.toBeInTheDocument();
  });

  it("minimises, preserves draft across internal navigation and query changes, supports Escape and explicit discard", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildDefaultFetch());
    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByTestId("floating-quick-save-expanded");
    fireEvent.change(screen.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/draft-link?ref=abc" },
    });
    expect(
      screen.getByText(/Query parameters detected\. Extraction will wait for your explicit/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add a private note" }));
    fireEvent.change(screen.getByLabelText("Private note"), {
      target: { value: "Read before Friday meeting" },
    });

    // Escape inside the panel minimises it.
    fireEvent.keyDown(screen.getByLabelText(/Link URL/i), { key: "Escape" });
    const launcher = await screen.findByRole("button", {
      name: "Open quick save (unsaved draft)",
    });
    expect(launcher).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    // Reopen -> draft preserved.
    fireEvent.click(launcher);
    expect(screen.getByLabelText(/Link URL/i)).toHaveValue(
      "https://example.com/draft-link?ref=abc",
    );
    expect(screen.getByLabelText("Private note")).toHaveValue("Read before Friday meeting");

    // Navigate internally via Full form link -> hides on /app/resources/new without losing draft.
    fireEvent.click(screen.getByRole("link", { name: "Full form" }));
    await waitFor(() => {
      expect(screen.queryByTestId("floating-quick-save-expanded")).not.toBeInTheDocument();
      expect(screen.queryByTestId("floating-quick-save-collapsed")).not.toBeInTheDocument();
    });

    // Navigate back to /app -> stays collapsed (does NOT auto-reopen), draft still preserved!
    window.history.pushState(null, "", "/app");
    window.dispatchEvent(new PopStateEvent("popstate"));
    const launcherBack = await screen.findByRole("button", {
      name: "Open quick save (unsaved draft)",
    });
    fireEvent.click(launcherBack);
    expect(screen.getByLabelText(/Link URL/i)).toHaveValue(
      "https://example.com/draft-link?ref=abc",
    );
    expect(screen.getByLabelText("Private note")).toHaveValue("Read before Friday meeting");

    // Explicit discard clears everything.
    fireEvent.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(screen.getByLabelText(/Link URL/i)).toHaveValue("");
    expect(screen.queryByLabelText("Private note")).not.toBeInTheDocument();
  });

  it("saves URL + private note + reminder in one request, prevents double submits, shows toast, and collapses", async () => {
    const deferred = createDeferred<Response>();
    const payloads: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        create: async (_url, init) => {
          payloads.push({
            body: JSON.parse(String(init?.body ?? "{}")),
            headers: new Headers(init?.headers),
          });
          return deferred.promise;
        },
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    const q = within(panel);
    fireEvent.change(q.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/with-reminder" },
    });
    fireEvent.click(q.getByRole("button", { name: "Add a private note" }));
    fireEvent.change(q.getByLabelText("Private note"), {
      target: { value: "Check pricing details" },
    });
    fireEvent.click(q.getByRole("button", { name: "Set a reminder" }));
    fireEvent.click(await q.findByRole("button", { name: "Tomorrow 09:00" }));

    const submitBtn = q.getByRole("button", { name: "Save link" });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn); // rapid double-click must be ignored

    await waitFor(() => expect(payloads).toHaveLength(1));
    expect(payloads[0]!.body).toMatchObject({
      url: "https://example.com/with-reminder",
      note: "Check pricing details",
      reminder: {
        expectedTimezone: "UTC",
        localTime: "09:00",
      },
    });
    expect(payloads[0]!.headers.get("x-sr-expected-user-id")).toBe(ALICE_ME.user.id);
    expect(payloads[0]!.headers.get("x-sr-expected-session-id")).toBe(ALICE_ME.session.id);

    deferred.resolve(
      mockJson(
        makeResourceDetail({
          id: "res-rem-1",
          originalUrl: "https://example.com/with-reminder",
          hasNote: true,
          note: "Check pricing details",
          activeReminder: {
            id: "rem-1",
            resourceId: "res-rem-1",
            dueAt: "2027-01-01T09:00:00.000Z",
            scheduledTimezone: "UTC",
            status: "scheduled",
            isOverdue: false,
            version: 1,
            source: "manual",
            sourceEnrichmentId: null,
            sourceExtractionGeneration: null,
            sourceDeadlineIndex: null,
            sourceDeadlineDecision: null,
            sourceDeadlineDateIso: null,
            sourceDeadlineLabel: null,
            completedAt: null,
            cancelledAt: null,
            createdAt: "2026-12-29T05:00:00.000Z",
            updatedAt: "2026-12-29T05:00:00.000Z",
          },
        }),
        201,
      ),
    );

    expect(await screen.findByText("Link saved.")).toBeInTheDocument();
    expect(await screen.findByTestId("floating-quick-save-collapsed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open quick save" })).toBeInTheDocument();
  });

  it("handles validation errors, duplicate URL with Open existing link while preserving draft, and ignores stale responses after session change", async () => {
    const staleCreate = createDeferred<Response>();
    let createCall = 0;
    let currentMe = ALICE_ME;

    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        me: () => mockJson(currentMe),
        create: async () => {
          createCall += 1;
          if (createCall === 1) {
            return mockJson(
              {
                error: {
                  code: "RESOURCE_DUPLICATE",
                  message: "Already saved.",
                  existingResourceId: "res-existing-42",
                },
              },
              409,
            );
          }
          return staleCreate.promise;
        },
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    const q = within(panel);

    // Invalid URL rejected client-side without calling API.
    fireEvent.change(q.getByLabelText(/Link URL/i), {
      target: { value: "javascript:alert(1)" },
    });
    fireEvent.click(q.getByRole("button", { name: "Save link" }));
    expect(await q.findByRole("alert")).toBeInTheDocument();
    expect(createCall).toBe(0);

    // Duplicate response shows link and preserves note draft.
    fireEvent.change(q.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/dup" },
    });
    fireEvent.click(q.getByRole("button", { name: "Add a private note" }));
    fireEvent.change(q.getByLabelText("Private note"), {
      target: { value: "Keep this draft note" },
    });
    fireEvent.click(q.getByRole("button", { name: "Save link" }));

    expect(await q.findByText("You already saved this link.")).toBeInTheDocument();
    expect(q.getByRole("link", { name: "Open existing saved link" })).toHaveAttribute(
      "href",
      "/app/resources/res-existing-42",
    );
    expect(q.getByLabelText("Private note")).toHaveValue("Keep this draft note");

    // Start a second save, then simulate sign-out / account switch to Bob via BroadcastChannel or sign-out.
    fireEvent.click(q.getByRole("button", { name: "Save link" }));
    await waitFor(() => expect(createCall).toBe(2));

    currentMe = BOB_ME;
    window.history.replaceState(null, "", "/");
    // Stale Alice completion must not toast after unmount/switch.
    cleanup();
    staleCreate.resolve(mockJson(makeResourceDetail({ id: "stale-alice-res" }), 201));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Link saved.")).not.toBeInTheDocument();
  });

  it("clears private draft state immediately on sign-out and removes the panel", async () => {
    let signedOut = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        me: () => (signedOut ? new Response(null, { status: 401 }) : mockJson(ALICE_ME)),
      }),
    );

    window.history.replaceState(null, "", "/app/dashboard");
    render(<App />);

    await screen.findByTestId("floating-quick-save-expanded");
    fireEvent.change(screen.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/private-alice-url" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add a private note" }));
    fireEvent.change(screen.getByLabelText("Private note"), {
      target: { value: "Alice private secret note" },
    });

    // Sign out via AppShell button.
    signedOut = true;
    const signOutBtns = await screen.findAllByRole("button", { name: "Sign out" });
    fireEvent.click(signOutBtns[0]!);

    await waitFor(() => {
      expect(screen.queryByTestId("floating-quick-save-expanded")).not.toBeInTheDocument();
      expect(screen.queryByTestId("floating-quick-save-collapsed")).not.toBeInTheDocument();
    });
    expect(document.body.textContent).not.toContain("Alice private secret note");
    expect(document.body.textContent).not.toContain("private-alice-url");
  });

  it("manages keyboard focus deliberately without stealing focus on auto-open or async completion under StrictMode", async () => {
    const deferred = createDeferred<Response>();
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        create: async () => deferred.promise,
      }),
    );

    window.history.replaceState(null, "", "/");
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    // Auto-open on initial document load must NOT steal focus.
    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    expect(document.activeElement).not.toBe(within(panel).getByLabelText(/Link URL/i));

    // Minimise via Escape from inside the panel -> focus returns to collapsed launcher.
    within(panel)
      .getByLabelText(/Link URL/i)
      .focus();
    fireEvent.keyDown(within(panel).getByLabelText(/Link URL/i), { key: "Escape" });
    const launcher = await screen.findByRole("button", { name: "Open quick save" });
    await waitFor(() => {
      expect(document.activeElement).toBe(launcher);
    });

    // Deliberately activating collapsed launcher transfers focus to URL input (even in StrictMode).
    fireEvent.click(launcher);
    const reopened = await screen.findByTestId("floating-quick-save-expanded");
    const urlInput = within(reopened).getByLabelText(/Link URL/i);
    await waitFor(() => {
      expect(document.activeElement).toBe(urlInput);
    });

    // Submitting while focus is inside the panel, then moving focus elsewhere mid-flight,
    // must NOT steal focus back to the collapsed launcher when the save finishes.
    fireEvent.change(urlInput, { target: { value: "https://example.com/async-focus" } });
    const submitBtn = within(reopened).getByRole("button", { name: "Save link" });
    submitBtn.focus();
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(within(reopened).getByRole("button", { name: "Saving..." })).toBeDisabled();
    });

    const externalTarget = screen
      .getAllByRole("link")
      .find((el) => !reopened.contains(el) && el.textContent?.trim().length);
    expect(externalTarget).toBeDefined();
    externalTarget!.focus();
    expect(document.activeElement).toBe(externalTarget);

    deferred.resolve(mockJson(makeResourceDetail({ id: "res-async-focus" }), 201));
    expect(await screen.findByText("Link saved.")).toBeInTheDocument();
    expect(await screen.findByTestId("floating-quick-save-collapsed")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 25));
    expect(document.activeElement).toBe(externalTarget);
  });

  it("returns focus to the collapsed launcher after successful save when focus stayed inside the panel", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        create: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect(body).toEqual({ url: "https://example.com/url-only" });
          return mockJson(
            makeResourceDetail({ id: "res-url-only", originalUrl: "https://example.com/url-only" }),
            201,
          );
        },
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    const urlInput = within(panel).getByLabelText(/Link URL/i);
    urlInput.focus();
    fireEvent.change(urlInput, { target: { value: "https://example.com/url-only" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save link" }));

    expect(await screen.findByText("Link saved.")).toBeInTheDocument();
    const launcher = await screen.findByRole("button", { name: "Open quick save" });
    await waitFor(() => {
      expect(document.activeElement).toBe(launcher);
    });
  });

  it("isolates a genuine mounted User A -> User B session switch and drops stale User A completions", async () => {
    const staleCreate = createDeferred<Response>();
    let currentMe = ALICE_ME;
    let createCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        me: () => mockJson(currentMe),
        create: async () => {
          createCalls += 1;
          return staleCreate.promise;
        },
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const alicePanel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    fireEvent.change(within(alicePanel).getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/alice-secret-switch" },
    });
    fireEvent.click(within(alicePanel).getByRole("button", { name: "Add a private note" }));
    fireEvent.change(within(alicePanel).getByLabelText("Private note"), {
      target: { value: "Alice confidential note" },
    });
    fireEvent.click(within(alicePanel).getByRole("button", { name: "Save link" }));
    await waitFor(() => expect(createCalls).toBe(1));

    // Switch session in place while <App /> remains mounted via BroadcastChannel.
    currentMe = BOB_ME;
    const sender = new BroadcastChannel("savedue-auth-events");
    sender.postMessage({ type: "signed-in", at: Date.now() });
    sender.close();

    // Wait for Bob's fresh session mount; Alice's draft must be completely gone.
    await waitFor(() => {
      expect(document.body.textContent).not.toContain("Alice confidential note");
      expect(document.body.textContent).not.toContain("alice-secret-switch");
    });

    // Reopen Quick Save as Bob (if collapsed after session change) so we also verify
    // stale Alice completion never collapses Bob's active panel.
    const bobLauncher = screen.queryByRole("button", { name: /Open quick save/i });
    if (bobLauncher) {
      fireEvent.click(bobLauncher);
    }
    const bobPanel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    expect(within(bobPanel).getByLabelText(/Link URL/i)).toHaveValue("");
    expect(within(bobPanel).queryByLabelText("Private note")).not.toBeInTheDocument();

    // Now resolve Alice's stale in-flight request while Bob is actively mounted.
    staleCreate.resolve(
      mockJson(
        makeResourceDetail({
          id: "stale-alice-res",
          originalUrl: "https://example.com/alice-secret-switch",
          note: "Alice confidential note",
        }),
        201,
      ),
    );
    await new Promise((r) => setTimeout(r, 40));

    expect(screen.queryByText("Link saved.")).not.toBeInTheDocument();
    expect(screen.getByTestId("floating-quick-save-expanded")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Alice confidential note");
    expect(document.body.textContent).not.toContain("alice-secret-switch");
  });

  it("handles SESSION_CONTEXT_MISMATCH (409) by clearing session and navigating to /sign-in", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        create: async () =>
          mockJson(
            {
              error: {
                code: "SESSION_CONTEXT_MISMATCH",
                message: "Your active session changed.",
              },
            },
            409,
          ),
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    fireEvent.change(within(panel).getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/mismatch" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Save link" }));

    await waitFor(() => {
      expect(window.location.pathname).toBe("/sign-in");
    });
    expect(screen.queryByTestId("floating-quick-save-expanded")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-quick-save-collapsed")).not.toBeInTheDocument();
  });

  it("recovers from network failure and HTTP 429 rate limit without losing draft and sends URL + note payload cleanly", async () => {
    let attempt = 0;
    const payloads: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(
      buildDefaultFetch({
        create: async (_url, init) => {
          attempt += 1;
          payloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          if (attempt === 1) {
            throw new TypeError("Failed to fetch");
          }
          if (attempt === 2) {
            return mockJson(
              {
                error: {
                  code: "RATE_LIMITED",
                  message: "Too many save attempts. Please wait a moment.",
                },
              },
              429,
            );
          }
          return mockJson(
            makeResourceDetail({
              id: "res-retry-ok",
              originalUrl: "https://example.com/retry-note",
              hasNote: true,
              note: "Keep across retries",
            }),
            201,
          );
        },
      }),
    );

    window.history.replaceState(null, "", "/");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded", undefined, {
      timeout: 5_000,
    });
    const q = within(panel);
    fireEvent.change(q.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/retry-note" },
    });
    fireEvent.click(q.getByRole("button", { name: "Add a private note" }));
    fireEvent.change(q.getByLabelText("Private note"), {
      target: { value: "Keep across retries" },
    });

    // Attempt 1: network failure preserves draft.
    fireEvent.click(q.getByRole("button", { name: "Save link" }));
    expect(await q.findByRole("alert")).toBeInTheDocument();
    expect(q.getByLabelText(/Link URL/i)).toHaveValue("https://example.com/retry-note");
    expect(q.getByLabelText("Private note")).toHaveValue("Keep across retries");

    // Attempt 2: HTTP 429 preserves draft.
    fireEvent.click(q.getByRole("button", { name: "Save link" }));
    expect(await q.findByRole("alert")).toBeInTheDocument();
    expect(q.getByLabelText(/Link URL/i)).toHaveValue("https://example.com/retry-note");
    expect(q.getByLabelText("Private note")).toHaveValue("Keep across retries");

    // Attempt 3: succeeds with exact URL + note payload (no reminder).
    fireEvent.click(q.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Link saved.")).toBeInTheDocument();
    expect(payloads[2]).toEqual({
      url: "https://example.com/retry-note",
      note: "Keep across retries",
    });
  });

  it("marks Quick Save inert and aria-hidden while the AppShell mobile navigation drawer is open", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(buildDefaultFetch());
    window.history.replaceState(null, "", "/app");
    render(<App />);

    const panel = await screen.findByTestId("floating-quick-save-expanded");
    expect(panel).not.toHaveAttribute("inert");
    expect(panel).not.toHaveAttribute("aria-hidden");

    fireEvent.change(within(panel).getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/drawer-draft" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Open navigation menu" }));
    await waitFor(() => {
      expect(panel).toHaveAttribute("inert");
      expect(panel).toHaveAttribute("aria-hidden", "true");
    });

    fireEvent.click(screen.getByRole("button", { name: "Close navigation menu" }));
    await waitFor(() => {
      expect(panel).not.toHaveAttribute("inert");
      expect(panel).not.toHaveAttribute("aria-hidden");
    });
    expect(within(panel).getByLabelText(/Link URL/i)).toHaveValue(
      "https://example.com/drawer-draft",
    );
  });
});
