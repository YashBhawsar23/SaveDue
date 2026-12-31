import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/ResourceDetailPage.js"),
  ]);
});
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { queryKeys } from "./lib/query-keys.js";
import type { ResourceDetail } from "./lib/resources-api.js";
import { ResourceDetailPage } from "./pages/ResourceDetailPage.js";
import { RouterProvider } from "./router.js";

const mockUser = {
  user: {
    id: "user-s9-1",
    name: "Alice Reader",
    email: "alice@example.com",
    emailVerified: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  preferences: {
    timezone: "UTC",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  session: {
    id: "sess-s9-1",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  },
};

const RESOURCE_ID = "11111111-1111-4111-8111-111111111111";

function makeDetail(overrides: Partial<ResourceDetail["extraction"]> = {}): ResourceDetail {
  return {
    id: RESOURCE_ID,
    originalUrl: "https://example.com/guide",
    normalisedUrl: "https://example.com/guide",
    title: "Saved Manual Title",
    description: null,
    note: null,
    isFavourite: false,
    status: "active",
    processingStatus: "manual",
    progressStatus: "unreviewed",
    reviewedAt: null,
    completedAt: null,
    activeReminder: null,
    archivedAt: null,
    categoryId: null,
    tagIds: [],
    hasNote: false,
    version: 1,
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    extraction: {
      status: "extracted",
      errorCode: null,
      errorMessage: null,
      sourceHost: "example.com",
      hasQueryParams: false,
      requiresQueryConsent: false,
      canRequestExtraction: true,
      siteName: "Example Docs",
      wordCount: 42,
      extractedAt: "2026-12-20T10:01:00.000Z",
      updatedAt: "2026-12-20T10:01:00.000Z",
      title: "Extracted <script>alert(1)</script> Title",
      description: "Clean summary from meta tag.",
      language: "en",
      readableText: "Plain text body <b>never rendered as HTML</b>.",
      httpStatus: 200,
      requestedAt: "2026-12-20T10:00:05.000Z",
      startedAt: "2026-12-20T10:00:10.000Z",
      ...overrides,
    },
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Stage 09 — ResourceDetailPage extraction UI, XSS safety & query privacy modal", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("renders machine-extracted metadata strictly as plain text with collapsible readable text", async () => {
    window.history.replaceState(null, "", `/app/resources/${RESOURCE_ID}`);
    const detail = makeDetail();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/me")) return jsonResp(mockUser);
      if (url.includes("/api/categories")) return jsonResp({ items: [], nextCursor: null });
      if (url.includes("/api/tags")) return jsonResp({ items: [], nextCursor: null });
      if (url.includes(`/api/resources/${RESOURCE_ID}`)) return jsonResp(detail);
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r1" }, 404);
    });

    render(<App />);

    await screen.findByText("Extracted from page");
    expect(screen.getByText("Saved Manual Title")).toBeTruthy();
    // Script tag must render strictly as inert literal text!
    expect(screen.getByText("Extracted <script>alert(1)</script> Title")).toBeTruthy();
    expect(screen.getByText("Example Docs")).toBeTruthy();
    expect(screen.getByText("42 words")).toBeTruthy();
    expect(document.querySelectorAll("script").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Show extracted text" }));
    expect(await screen.findByText("Plain text body <b>never rendered as HTML</b>.")).toBeTruthy();
  });

  it("shows privacy confirmation modal before extracting a query-bearing URL", async () => {
    window.history.replaceState(null, "", `/app/resources/${RESOURCE_ID}`);
    const initial = {
      ...makeDetail({
        status: "not_requested",
        errorCode: "QUERY_CONSENT_REQUIRED",
        errorMessage: "This link contains query parameters.",
        hasQueryParams: true,
        requiresQueryConsent: true,
        canRequestExtraction: true,
        title: null,
        description: null,
        readableText: null,
        siteName: null,
        wordCount: null,
        extractedAt: null,
      }),
      originalUrl: "https://example.com/search?page=2",
      normalisedUrl: "https://example.com/search?page=2",
    };

    const extractCalls: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/me")) return jsonResp(mockUser);
      if (url.includes("/api/categories")) return jsonResp({ items: [], nextCursor: null });
      if (url.includes("/api/tags")) return jsonResp({ items: [], nextCursor: null });
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/extraction`)) {
        extractCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonResp(
          {
            ...initial,
            extraction: {
              ...initial.extraction,
              status: "queued",
              errorCode: null,
              errorMessage: null,
              canRequestExtraction: false,
            },
          },
          202,
        );
      }
      if (url.includes(`/api/resources/${RESOURCE_ID}`)) return jsonResp(initial);
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r2" }, 404);
    });

    render(<App />);

    const btn = await screen.findByRole("button", { name: "Extract details" });
    fireEvent.click(btn);

    expect(await screen.findByText("Extract a link with query parameters?")).toBeTruthy();
    expect(extractCalls).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Extract anyway" }));
    await waitFor(() => {
      expect(extractCalls).toEqual([
        {
          allowQueryParams: true,
          expectedUrl: "https://example.com/search?page=2",
          expectedVersion: 1,
        },
      ]);
    });
    expect(await screen.findByText("Queued")).toBeTruthy();
  });

  it("Stage 09-R2: invalidates query-consent dialog on URL/version/session change and never submits stale or cancelled consent", async () => {
    window.history.replaceState(null, "", `/app/resources/${RESOURCE_ID}`);
    let currentDetail: ResourceDetail = {
      ...makeDetail({
        status: "not_requested",
        errorCode: "QUERY_CONSENT_REQUIRED",
        errorMessage: "This link contains query parameters.",
        hasQueryParams: true,
        requiresQueryConsent: true,
        canRequestExtraction: true,
        title: null,
        description: null,
        readableText: null,
        siteName: null,
        wordCount: null,
        extractedAt: null,
      }),
      originalUrl: "https://example.com/search?page=1",
      normalisedUrl: "https://example.com/search?page=1",
      version: 1,
    };

    const extractCalls: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/categories")) return jsonResp({ items: [], nextCursor: null });
      if (url.includes("/api/tags")) return jsonResp({ items: [], nextCursor: null });
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/extraction`)) {
        extractCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonResp(
          {
            ...currentDetail,
            extraction: {
              ...currentDetail.extraction,
              status: "queued",
              errorCode: null,
              errorMessage: null,
              canRequestExtraction: false,
            },
          },
          202,
        );
      }
      if (url.includes(`/api/resources/${RESOURCE_ID}`)) return jsonResp(currentDetail);
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r3" }, 404);
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
    });
    const makeAuth = (gen: number): AuthContextValue => ({
      status: "authenticated",
      account: mockUser,
      error: null,
      sessionGeneration: gen,
      isCurrentSession: (g) => g === gen,
      refreshSession: async () => true,
      setAuthenticatedAccount: () => {},
      clearAccount: () => {},
      signOut: async () => ({ status: "signed_out" }),
    });

    const renderWithAuth = (gen: number) => (
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={makeAuth(gen)}>
          <ToastProvider>
            <RouterProvider>
              <ResourceDetailPage resourceId={RESOURCE_ID} />
            </RouterProvider>
          </ToastProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );

    const view = render(renderWithAuth(1));

    // 1. Open dialog and cancel — zero extraction requests sent.
    fireEvent.click(await screen.findByRole("button", { name: "Extract details" }));
    expect(await screen.findByText("Extract a link with query parameters?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep manual" }));
    expect(screen.queryByText("Extract a link with query parameters?")).toBeNull();
    expect(extractCalls).toHaveLength(0);

    // 2. Open dialog on v1/page=1, then update cached resource to v2/page=2 while dialog is open.
    fireEvent.click(screen.getByRole("button", { name: "Extract details" }));
    expect(await screen.findByText("Extract a link with query parameters?")).toBeTruthy();

    currentDetail = {
      ...currentDetail,
      originalUrl: "https://example.com/search?page=2",
      normalisedUrl: "https://example.com/search?page=2",
      version: 2,
    };
    act(() => {
      queryClient.setQueryData(
        queryKeys.resourceDetail(mockUser.user.id, RESOURCE_ID),
        currentDetail,
      );
    });

    // Dialog MUST invalidate and close automatically; ZERO extraction requests sent!
    await waitFor(() => {
      expect(screen.queryByText("Extract a link with query parameters?")).toBeNull();
    });
    expect(await screen.findByText(/changed while the confirmation dialog was open/i)).toBeTruthy();
    expect(extractCalls).toHaveLength(0);

    // 3. Open dialog on gen=1, then switch authenticated session generation to gen=2.
    fireEvent.click(screen.getByRole("button", { name: "Extract details" }));
    expect(await screen.findByText("Extract a link with query parameters?")).toBeTruthy();
    view.rerender(renderWithAuth(2));
    await waitFor(() => {
      expect(screen.queryByText("Extract a link with query parameters?")).toBeNull();
    });
    expect(extractCalls).toHaveLength(0);

    // 4. Fresh explicit confirmation under gen=2 submits ONLY the reviewed v2/page=2 snapshot.
    fireEvent.click(screen.getByRole("button", { name: "Extract details" }));
    expect(await screen.findByText("Extract a link with query parameters?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Extract anyway" }));
    await waitFor(() => {
      expect(extractCalls).toEqual([
        {
          allowQueryParams: true,
          expectedUrl: "https://example.com/search?page=2",
          expectedVersion: 2,
        },
      ]);
    });
  });
});
