import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { App } from "./App.js";

beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/LibraryPage.js"),
    import("./pages/SaveResourcePage.js"),
    import("./pages/ResourceDetailPage.js"),
    import("./pages/EditResourcePage.js"),
    import("./pages/DictionaryPages.js"),
  ]);
});
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { ConfirmDialog } from "./components/ui/Modal.js";
import { isSafeExternalHttpUrl } from "./lib/resources-api.js";
import type { MePayload } from "./api.js";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const RES_1 = "aaaaaaa1-1111-4111-8111-111111111111";
const RES_2 = "aaaaaaa2-1111-4111-8111-111111111111";
const CAT_1 = "ccccccc1-1111-4111-8111-111111111111";
const TAG_1 = "ddddddd1-1111-4111-8111-111111111111";

function mePayload(id: string, name: string, email: string): MePayload {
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
      id: "sess-12345678",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("Stage 06 security and validation helpers", () => {
  it("allows canonical http/https URLs and rejects unsafe or ambiguous schemes", () => {
    expect(isSafeExternalHttpUrl("https://example.com/docs")).toBe(true);
    expect(isSafeExternalHttpUrl("http://example.org/path?a=1")).toBe(true);
    expect(isSafeExternalHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeExternalHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalHttpUrl("http://127.1/")).toBe(false);
  });
});

describe("AuthProvider stale refresh race protection", () => {
  it("ignores a delayed /api/me response after clearAccount() is called", async () => {
    let resolveDelayed!: (value: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      resolveDelayed = resolve;
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockReturnValueOnce(delayed);

    let triggerRefresh!: () => Promise<MePayload | null>;
    let triggerClear!: () => void;

    function Probe() {
      const auth = useAuth();
      useEffect(() => {
        triggerRefresh = auth.refresh;
        triggerClear = auth.clearAccount;
      }, [auth]);
      return (
        <div data-testid="auth-state">
          {auth.status}:{auth.account?.user.name ?? "none"}
        </div>
      );
    }

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("auth-state")).toHaveTextContent("unauthenticated:none"),
    );

    const inflight = triggerRefresh();
    triggerClear();
    resolveDelayed(jsonResponse(mePayload(ALICE_ID, "Alice Stale", "alice@example.invalid")));
    await inflight;

    expect(screen.getByTestId("auth-state")).toHaveTextContent("unauthenticated:none");
  });
});

describe("Library, Detail, Edit, Save, and Bulk workflows", () => {
  it("renders library rows with safe links, no note body leak, and supports bulk archive conflict preservation", async () => {
    let listCall = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid")));
      }
      if (url.includes("/api/categories")) {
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
      if (url.includes("/api/tags")) {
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
      if (url.includes("/api/resources/bulk") && method === "POST") {
        return Promise.resolve(
          jsonResponse({ error: { code: "RESOURCE_VERSION_CONFLICT", message: "Conflict" } }, 409),
        );
      }
      if (url.includes("/api/resources?") && method === "GET") {
        listCall += 1;
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: RES_1,
                originalUrl: "https://example.com/guide",
                normalisedUrl: "https://example.com/guide",
                title: "Security Guide",
                description: "Helpful checklist",
                isFavourite: true,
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
                categoryId: CAT_1,
                tagIds: [TAG_1],
                hasNote: true,
                version: listCall === 1 ? 1 : 2,
                createdAt: "2026-01-02T00:00:00Z",
                updatedAt: "2026-01-02T00:00:00Z",
              },
              {
                id: RES_2,
                originalUrl: "https://docs.example.org/ref",
                normalisedUrl: "https://docs.example.org/ref",
                title: null,
                description: null,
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
                version: 1,
                createdAt: "2026-01-03T00:00:00Z",
                updatedAt: "2026-01-03T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByText("Security Guide");
    expect(screen.getByRole("link", { name: "docs.example.org" })).toBeInTheDocument();
    expect(screen.getByText("Has note")).toBeInTheDocument();
    expect(screen.getByText("Reading")).toBeInTheDocument();
    expect(screen.getByText("security")).toBeInTheDocument();

    const extLink = screen.getByRole("link", { name: /example\.com/i });
    expect(extLink).toHaveAttribute("target", "_blank");
    expect(extLink).toHaveAttribute("rel", "noopener noreferrer");

    // Select item and trigger bulk archive that returns 409 conflict.
    const checkbox = screen.getByRole("checkbox", { name: "Select Security Guide" });
    fireEvent.click(checkbox);
    expect(screen.getByText("1 selected")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));

    await screen.findByText(/Your selection has been kept while the list refreshes/i);
    // Selection stays checked after conflict!
    expect(checkbox).toBeChecked();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/resources/bulk"))).toBe(
      true,
    );
  });

  it("handles duplicate resource save while preserving the user draft and linking existing resource", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid")));
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith("/api/resources") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: "RESOURCE_DUPLICATE",
                message: "Duplicate",
                existingResourceId: RES_1,
              },
            },
            409,
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/resources/new");
    render(<App />);

    const urlInput = await screen.findByLabelText(/Link URL/i);
    fireEvent.change(urlInput, { target: { value: "https://example.com/dup" } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));

    await screen.findByText("This link is already in your library.");
    expect(urlInput).toHaveValue("https://example.com/dup");
    expect(screen.getByRole("link", { name: "Open existing link" })).toHaveAttribute(
      "href",
      `/app/resources/${RES_1}`,
    );
  });

  it("renders private notes strictly as plain text against XSS payloads", async () => {
    const payload = "<script>alert(1)</script><img src=x onerror=alert(2)>";
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid")));
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith(`/api/resources/${RES_1}`)) {
        return Promise.resolve(
          jsonResponse({
            id: RES_1,
            originalUrl: "https://example.com/xss",
            normalisedUrl: "https://example.com/xss",
            title: "<b>Not Bold</b>",
            description: "Plain text desc",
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
            hasNote: true,
            note: payload,
            version: 1,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", `/app/resources/${RES_1}`);
    const { container } = render(<App />);

    await screen.findByText(payload);
    expect(screen.getByRole("heading", { level: 1, name: "<b>Not Bold</b>" })).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("preserves unsaved edits on edit version conflict and exposes reload action", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid")));
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith(`/api/resources/${RES_1}`) && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            id: RES_1,
            originalUrl: "https://example.com/edit",
            normalisedUrl: "https://example.com/edit",
            title: "Original title",
            description: null,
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
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      if (url.endsWith(`/api/resources/${RES_1}`) && method === "PATCH") {
        return Promise.resolve(
          jsonResponse(
            { error: { code: "RESOURCE_VERSION_CONFLICT", message: "Version mismatch" } },
            409,
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", `/app/resources/${RES_1}/edit`);
    render(<App />);

    const titleInput = await screen.findByLabelText(/^Title/);
    fireEvent.change(titleInput, { target: { value: "My unsaved edit" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText(/Your draft has been kept below/i);
    expect(titleInput).toHaveValue("My unsaved edit");
    expect(
      screen.getByRole("button", { name: "Load latest version to compare" }),
    ).toBeInTheDocument();
  });

  it("shows Not Found for invalid resource UUID paths without calling the resource API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/me")) {
        return Promise.resolve(jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid")));
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/resources/not-a-valid-uuid");
    render(<App />);

    await screen.findByText("Link not found");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("not-a-valid-uuid"))).toBe(false);
  });

  it("prevents delayed User A resource responses from leaking after switching to User B", async () => {
    let resolveAliceList!: (res: Response) => void;
    const aliceListPromise = new Promise<Response>((resolve) => {
      resolveAliceList = resolve;
    });
    let currentUser: "alice" | "bob" = "alice";

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(
            currentUser === "alice"
              ? mePayload(ALICE_ID, "Alice", "alice@example.invalid")
              : mePayload(BOB_ID, "Bob", "bob@example.invalid"),
          ),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        if (currentUser === "alice") {
          return aliceListPromise;
        }
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: RES_2,
                originalUrl: "https://bob.example.com/private",
                normalisedUrl: "https://bob.example.com/private",
                title: "Bob Private Link",
                description: null,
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
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        currentUser = "bob";
        return Promise.resolve(jsonResponse({ success: true }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByRole("heading", { level: 1, name: "Library" });
    // Sign out Alice while Alice's resource list fetch is still in flight.
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { level: 1, name: "Sign in" });

    // Mount Bob fresh and resolve Alice's delayed response afterwards.
    cleanup();
    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByText("Bob Private Link");
    resolveAliceList(
      jsonResponse({
        items: [
          {
            id: RES_1,
            originalUrl: "https://alice.example.com/secret",
            normalisedUrl: "https://alice.example.com/secret",
            title: "Alice Secret Link",
            description: null,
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
            version: 1,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Alice Secret Link")).not.toBeInTheDocument();
    expect(screen.getByText("Bob Private Link")).toBeInTheDocument();
  });
});

describe("ConfirmDialog keyboard and focus behaviour", () => {
  it("focuses Cancel by default on destructive dialogs and closes on Escape", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        destructive
        title="Delete item?"
        description="Cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(cancelBtn).toHaveFocus());

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
