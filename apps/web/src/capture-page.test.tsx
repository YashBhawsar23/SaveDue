import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExpectedAuthContext, type ApiResult, type MePayload } from "./api.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { resourcesApi, type ResourceDetail } from "./lib/resources-api.js";
import { CapturePage } from "./pages/CapturePage.js";
import { ExtensionGuidePage } from "./pages/ExtensionGuidePage.js";
import { RouterProvider } from "./router.js";
import { useRouter } from "./router-hooks.js";

function makeAccount(id: string, email: string, sessionId = `sess-${id}`): MePayload {
  return {
    user: { id, email, name: email.split("@")[0] ?? "User", emailVerified: true },
    session: { id: sessionId, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
    preferences: { timezone: "Asia/Kolkata" },
    isOwner: false,
  };
}

function makeResource(id: string, url: string): ResourceDetail {
  return {
    id,
    originalUrl: url,
    normalisedUrl: url,
    title: "Captured Article",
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
    createdAt: "2026-12-30T10:00:00.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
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
  };
}

function createAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  const account =
    overrides.account !== undefined ? overrides.account : makeAccount("u-1", "alice@example.com");
  const generation = overrides.sessionGeneration ?? 1;
  return {
    status: account ? "authenticated" : "unauthenticated",
    account,
    error: null,
    sessionGeneration: generation,
    isCurrentSession: (gen, uid, sid) =>
      account !== null &&
      gen === generation &&
      (uid === undefined || account.user.id === uid) &&
      (sid === undefined || account.session.id === sid),
    signOutWarning: null,
    clearSignOutWarning: vi.fn(),
    retryCooldownSeconds: 0,
    refresh: vi.fn().mockResolvedValue(null),
    clearAccount: vi.fn(),
    setAccount: vi.fn(),
    signOut: vi.fn().mockResolvedValue({ outcome: "confirmed" }),
    handleContextMismatch: vi.fn(),
    ...overrides,
  };
}

function RouterHashObserver() {
  const { location } = useRouter();
  return <span data-testid="router-hash">{location.hash}</span>;
}

function syncExpectedContext(auth: AuthContextValue) {
  setExpectedAuthContext(
    auth.account ? { userId: auth.account.user.id, sessionId: auth.account.session.id } : null,
    auth.sessionGeneration,
  );
}

function renderWithProviders(ui: React.ReactElement, auth: AuthContextValue) {
  syncExpectedContext(auth);
  return render(
    <DirtyGuardProvider>
      <RouterProvider>
        <AuthContext.Provider value={auth}>
          <RouterHashObserver />
          {ui}
        </AuthContext.Provider>
      </RouterProvider>
    </DirtyGuardProvider>,
  );
}

describe("Stage 21 / 21-R — CapturePage & ExtensionGuidePage", () => {
  beforeEach(() => {
    window.history.replaceState({ __srIdx: 0 }, "", "/capture");
  });

  afterEach(() => {
    cleanup();
    setExpectedAuthContext(null, 0);
    vi.restoreAllMocks();
  });

  it("scrubs the #url fragment from BOTH browser history and RouterProvider state, and saves without double submit", async () => {
    const targetUrl = "https://example.com/articles/deep-dive";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(targetUrl)}`,
    );

    const createSpy = vi.spyOn(resourcesApi, "create").mockResolvedValue({
      ok: true,
      status: 201,
      data: makeResource("res-1", targetUrl),
    });

    const auth = createAuthValue();
    renderWithProviders(<CapturePage />, auth);

    await waitFor(() => {
      expect(window.location.hash).toBe("");
      expect(screen.getByTestId("router-hash").textContent).toBe("");
    });
    expect(window.location.pathname).toBe("/capture");
    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);

    fireEvent.click(screen.getByRole("button", { name: /Add private note/i }));
    fireEvent.change(screen.getByLabelText(/Private note/i), {
      target: { value: "Read before Friday meeting" },
    });

    const saveBtn = screen.getByRole("button", { name: /^Save link$/i });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);

    await waitFor(() => expect(screen.getByText(/Link saved to your library/i)).toBeVisible());
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy.mock.calls[0]?.[0]).toEqual({
      url: targetUrl,
      note: "Read before Friday meeting",
    });
    expect(screen.getByRole("link", { name: /Open in SaveDue/i })).toHaveAttribute(
      "href",
      "/app/resources/res-1",
    );
  });

  it("rejects manually edited sensitive SaveDue URLs without dispatching resourcesApi.create", async () => {
    const createSpy = vi.spyOn(resourcesApi, "create");
    renderWithProviders(<CapturePage />, createAuthValue());

    const input = screen.getByLabelText(/Link URL/i) as HTMLInputElement;
    fireEvent.change(input, {
      target: { value: "https://www.savedue.online/reset-password?token=synthetic-token" },
    });
    await waitFor(() =>
      expect(
        screen.getByText(/SaveDue authentication and account pages cannot be saved/i),
      ).toBeVisible(),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.change(input, {
      target: { value: "https://savedue-private-beta.onrender.com/%73ign-in" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("does not leak captured URL into sign-in returnTo and never auto-saves after first sign-in", async () => {
    const targetUrl = "https://example.org/private-reading";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(targetUrl)}`,
    );
    const createSpy = vi.spyOn(resourcesApi, "create");
    const refresh = vi.fn().mockResolvedValue(null);

    const unauth = createAuthValue({ status: "unauthenticated", account: null, refresh });
    const { rerender } = renderWithProviders(<CapturePage />, unauth);

    await waitFor(() => expect(window.location.hash).toBe(""));
    const signInLink = screen.getByRole("link", { name: /Sign in in new tab/i });
    expect(signInLink).toHaveAttribute("href", "/sign-in");
    expect(signInLink.getAttribute("href")).not.toContain("returnTo");
    expect(signInLink.getAttribute("href")).not.toContain("private-reading");

    fireEvent.click(screen.getByRole("button", { name: /I've signed in/i }));
    expect(refresh).toHaveBeenCalledWith({ mode: "revalidate" });

    // First sign-in completes in another tab -> preserves initial URL, never auto-saves.
    const authed = createAuthValue({ sessionGeneration: 2 });
    syncExpectedContext(authed);
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider value={authed}>
            <RouterHashObserver />
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("clears ALL account-bound fields (including edited URL) on Alice->Bob switch and on sign-out", async () => {
    const targetUrl = "https://example.com/alice-edited";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent("https://example.com/initial")}`,
    );

    const alice = createAuthValue({
      account: makeAccount("u-1", "alice@example.com", "sess-alice"),
      sessionGeneration: 1,
    });
    const { rerender } = renderWithProviders(<CapturePage />, alice);

    fireEvent.change(screen.getByLabelText(/Link URL/i), { target: { value: targetUrl } });
    fireEvent.click(screen.getByRole("button", { name: /Add private note/i }));
    fireEvent.change(screen.getByLabelText(/Private note/i), {
      target: { value: "Alice secret note" },
    });

    // Switch authenticated user directly from Alice to Bob.
    const bob = createAuthValue({
      account: makeAccount("u-2", "bob@example.com", "sess-bob"),
      sessionGeneration: 2,
    });
    syncExpectedContext(bob);
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider value={bob}>
            <RouterHashObserver />
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect(screen.getByText(/Signed-in account changed/i)).toBeVisible();
    expect(screen.queryByDisplayValue("Alice secret note")).toBeNull();
    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe("");

    // Now Bob edits URL and signs out -> URL must be cleared from sign-in screen too.
    fireEvent.change(screen.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/bob-private" },
    });
    const signedOut = createAuthValue({
      status: "unauthenticated",
      account: null,
      sessionGeneration: 3,
    });
    syncExpectedContext(signedOut);
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider value={signedOut}>
            <RouterHashObserver />
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect(screen.getByText(/Session ended/i)).toBeVisible();
    expect(screen.queryByText(/bob-private/i)).toBeNull();
    expect(screen.queryByText(/alice-edited/i)).toBeNull();
  });

  it("ignores delayed responses from a previous account and blocks mismatched context before dispatch", async () => {
    let resolveDelayed!: (value: ApiResult<ResourceDetail>) => void;
    const createSpy = vi.spyOn(resourcesApi, "create").mockImplementation(
      () =>
        new Promise<ApiResult<ResourceDetail>>((resolve) => {
          resolveDelayed = resolve;
        }),
    );

    const alice = createAuthValue({
      account: makeAccount("u-1", "alice@example.com", "sess-alice"),
      sessionGeneration: 1,
    });
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent("https://example.com/delayed")}`,
    );
    const { rerender } = renderWithProviders(<CapturePage />, alice);

    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));

    // Switch to Bob BEFORE Alice's delayed response arrives.
    const bob = createAuthValue({
      account: makeAccount("u-2", "bob@example.com", "sess-bob"),
      sessionGeneration: 2,
    });
    syncExpectedContext(bob);
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider value={bob}>
            <RouterHashObserver />
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    resolveDelayed({
      ok: true,
      status: 201,
      data: makeResource("alice-delayed", "https://example.com/delayed"),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Link saved to your library/i)).toBeNull();

    // Now simulate stale expected auth context before dispatch -> must refuse to dispatch!
    setExpectedAuthContext({ userId: "u-1", sessionId: "sess-alice" }, 1);
    fireEvent.change(screen.getByLabelText(/Link URL/i), {
      target: { value: "https://example.com/bob-link" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Your session changed before saving/i)).toBeVisible();
  });

  it("shows duplicate-link link and preserves recoverable draft on network errors", async () => {
    const targetUrl = "https://example.com/existing";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(targetUrl)}`,
    );

    const createSpy = vi
      .spyOn(resourcesApi, "create")
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        errorCode: "RESOURCE_DUPLICATE",
        existingResourceId: "dup-42",
        message: "Duplicate",
      })
      .mockRejectedValueOnce(new Error("Offline"));

    renderWithProviders(<CapturePage />, createAuthValue());
    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));

    await waitFor(() => expect(screen.getByText(/You already saved this link/i)).toBeVisible());
    expect(screen.getByRole("link", { name: /Open existing saved link/i })).toHaveAttribute(
      "href",
      "/app/resources/dup-42",
    );

    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    await waitFor(() => expect(screen.getByText(/Unable to reach SaveDue/i)).toBeVisible());
    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);
    expect(createSpy).toHaveBeenCalledTimes(2);
  });

  it("renders ExtensionGuidePage with honest manual-install instructions and permissions", () => {
    window.history.replaceState({ __srIdx: 0 }, "", "/extension");
    renderWithProviders(<ExtensionGuidePage />, createAuthValue());
    expect(screen.getByRole("heading", { name: /SaveDue Browser Extension/i })).toBeVisible();
    expect(screen.getByText("activeTab")).toBeVisible();
    expect(screen.getByText("contextMenus")).toBeVisible();
    expect(screen.queryByRole("link", { name: /download.*\.zip/i })).toBeNull();
  });

  it("FIX-S23R-02: invalidates browser-captured title when URL changes, allows edit/clear, and preserves explicit custom title", async () => {
    const urlA = "https://example.com/article-a";
    const urlB = "https://example.com/article-b";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(urlA)}&title=${encodeURIComponent("Suggested Title A")}`,
    );

    const createSpy = vi
      .spyOn(resourcesApi, "create")
      .mockResolvedValue({ ok: true, status: 201, data: makeResource("res-b", urlB) });

    renderWithProviders(<CapturePage />, createAuthValue());

    const urlInput = screen.getByLabelText(/Link URL/i) as HTMLInputElement;
    const titleInput = screen.getByLabelText(/^Title$/i) as HTMLInputElement;
    expect(urlInput.value).toBe(urlA);
    expect(titleInput.value).toBe("Suggested Title A");

    // Changing URL invalidates the automatic captured title from URL A.
    fireEvent.change(urlInput, { target: { value: urlB } });
    expect(titleInput.value).toBe("");
    expect(screen.getByText(/Suggested title cleared because the link URL changed/i)).toBeVisible();

    // Submitting sends URL B with NO stale title from URL A.
    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0]?.[0]).toEqual({ url: urlB });

    // Save another resets all title state cleanly.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Save another link/i })).toBeVisible(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Save another link/i }));
    expect((screen.getByLabelText(/^Title$/i) as HTMLInputElement).value).toBe("");

    // Explicitly entered custom title is preserved across URL changes and can be cleared.
    fireEvent.change(screen.getByLabelText(/Link URL/i), { target: { value: urlA } });
    fireEvent.change(screen.getByLabelText(/^Title$/i), { target: { value: "My Custom Title" } });
    fireEvent.change(screen.getByLabelText(/Link URL/i), { target: { value: urlB } });
    expect((screen.getByLabelText(/^Title$/i) as HTMLInputElement).value).toBe("My Custom Title");

    fireEvent.change(screen.getByLabelText(/^Title$/i), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(2));
    expect(createSpy.mock.calls[1]?.[0]).toEqual({ url: urlB });
  });

  it("FIX-S23R2-02: preserves meaningful URL fragments when binding captured titles and keeps equivalent normalised URLs bound", async () => {
    const fragA = "https://example.com/app#/job/1";
    const fragB = "https://example.com/app#/job/2";
    const equivalentA = "https://EXAMPLE.COM:443/app#/job/1";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(fragA)}&title=${encodeURIComponent("Job One Title")}`,
    );

    const createSpy = vi
      .spyOn(resourcesApi, "create")
      .mockResolvedValue({ ok: true, status: 201, data: makeResource("res-frag", fragB) });

    renderWithProviders(<CapturePage />, createAuthValue());
    const urlInput = screen.getByLabelText(/Link URL/i) as HTMLInputElement;
    const titleInput = screen.getByLabelText(/^Title$/i) as HTMLInputElement;
    expect(titleInput.value).toBe("Job One Title");

    // Equivalent normalised URL (scheme/host casing + default :443 port) keeps captured title!
    fireEvent.change(urlInput, { target: { value: equivalentA } });
    expect(titleInput.value).toBe("Job One Title");

    // Changing only the meaningful non-empty fragment MUST clear the captured title!
    fireEvent.change(urlInput, { target: { value: fragB } });
    expect(titleInput.value).toBe("");
    expect(screen.getByText(/Suggested title cleared because the link URL changed/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /^Save link$/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0]?.[0]).toEqual({ url: fragB });
  });
});
