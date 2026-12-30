import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MePayload } from "./api.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { resourcesApi, type ResourceDetail } from "./lib/resources-api.js";
import { CapturePage } from "./pages/CapturePage.js";
import { ExtensionGuidePage } from "./pages/ExtensionGuidePage.js";
import { RouterProvider } from "./router.js";

function makeAccount(id: string, email: string): MePayload {
  return {
    user: { id, email, name: email.split("@")[0] ?? "User", emailVerified: true },
    session: { id: `sess-${id}`, expiresAt: "2030-01-01T00:00:00.000Z" },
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
  return {
    status: "authenticated",
    account: makeAccount("u-1", "alice@example.com"),
    error: null,
    sessionGeneration: 1,
    isCurrentSession: () => true,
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

function renderWithProviders(ui: React.ReactElement, auth: AuthContextValue) {
  return render(
    <DirtyGuardProvider>
      <RouterProvider>
        <AuthContext.Provider value={auth}>{ui}</AuthContext.Provider>
      </RouterProvider>
    </DirtyGuardProvider>,
  );
}

describe("Stage 21 — CapturePage & ExtensionGuidePage", () => {
  beforeEach(() => {
    window.history.replaceState({ __srIdx: 0 }, "", "/capture");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("scrubs the #url fragment promptly, keeps URL in memory, and saves without double submit", async () => {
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

    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(window.location.pathname).toBe("/capture");
    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);

    // Add a private note and submit twice rapidly.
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

  it("does not leak captured URL into sign-in returnTo and never auto-saves after sign-in", async () => {
    const targetUrl = "https://example.org/private-reading";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(targetUrl)}`,
    );
    const createSpy = vi.spyOn(resourcesApi, "create");
    const refresh = vi.fn().mockResolvedValue(null);

    const { rerender } = renderWithProviders(
      <CapturePage />,
      createAuthValue({ status: "unauthenticated", account: null, refresh }),
    );

    await waitFor(() => expect(window.location.hash).toBe(""));
    const signInLink = screen.getByRole("link", { name: /Sign in in new tab/i });
    expect(signInLink).toHaveAttribute("href", "/sign-in");
    expect(signInLink.getAttribute("href")).not.toContain("returnTo");
    expect(signInLink.getAttribute("href")).not.toContain("private-reading");

    fireEvent.click(screen.getByRole("button", { name: /I've signed in/i }));
    expect(refresh).toHaveBeenCalledWith({ mode: "revalidate" });

    // Simulate authentication completing in the other tab.
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider value={createAuthValue()}>
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("clears account-bound drafts immediately when the signed-in account changes", async () => {
    const targetUrl = "https://example.com/shared-article";
    window.history.replaceState(
      { __srIdx: 0 },
      "",
      `/capture#url=${encodeURIComponent(targetUrl)}`,
    );

    const { rerender } = renderWithProviders(
      <CapturePage />,
      createAuthValue({ account: makeAccount("u-1", "alice@example.com") }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Add private note/i }));
    fireEvent.change(screen.getByLabelText(/Private note/i), {
      target: { value: "Alice secret note" },
    });

    // Switch authenticated user to Bob.
    rerender(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthContext.Provider
            value={createAuthValue({
              account: makeAccount("u-2", "bob@example.com"),
              sessionGeneration: 2,
            })}
          >
            <CapturePage />
          </AuthContext.Provider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect(screen.getByText(/Signed-in account changed/i)).toBeVisible();
    expect(screen.queryByDisplayValue("Alice secret note")).toBeNull();
    expect((screen.getByLabelText(/Link URL/i) as HTMLInputElement).value).toBe(targetUrl);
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
});
