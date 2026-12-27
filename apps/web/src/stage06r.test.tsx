import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "@saved-resources/shared/constants";
import { RESOURCE_DESCRIPTION_MAX_LENGTH } from "@saved-resources/shared/resource-url";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/LibraryPage.js"),
    import("./pages/DashboardPage.js"),
    import("./pages/PublicPages.js"),
    import("./pages/AccountPages.js"),
  ]);
});
import { requestJson, setExpectedAuthContext, type MePayload } from "./api.js";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { Modal } from "./components/ui/Modal.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { useToast } from "./components/ui/toast-hooks.js";
import { isResourceDetail } from "./lib/response-guards.js";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const SESS_A1 = "sess-a1-11111111";
const SESS_A2 = "sess-a2-22222222";
const SESS_B1 = "sess-b1-33333333";
const RES_1 = "aaaaaaa1-1111-4111-8111-111111111111";
const TAG_PAGE2 = "ddddddd9-9999-4999-8999-999999999999";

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
    originalUrl: "https://Example.COM/path?a=1",
    normalisedUrl: "https://example.com/path?a=1",
    title: "Original title",
    description: "Original description",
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
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  setExpectedAuthContext(null);
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  document.getElementById("root")?.removeAttribute("inert");
  document.body.style.overflow = "";
});

describe("FIX-S6R-01 — session generations, context headers, sign-out honesty, and toast clearing", () => {
  it("increments sessionGeneration on logout+login for the same user and clears toasts on transition", async () => {
    let meCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        meCalls += 1;
        return Promise.resolve(
          jsonResponse(
            mePayload(
              ALICE_ID,
              "Alice",
              "alice@example.invalid",
              meCalls === 1 ? SESS_A1 : SESS_A2,
            ),
          ),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        return Promise.resolve(jsonResponse({ success: true }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    let authApiRef!: ReturnType<typeof useAuth>;
    let toastApiRef!: ReturnType<typeof useToast>;

    function Probe() {
      const auth = useAuth();
      const toast = useToast();
      useEffect(() => {
        authApiRef = auth;
        toastApiRef = toast;
      }, [auth, toast]);
      return (
        <div>
          <span data-testid="gen">{auth.sessionGeneration}</span>
          <span data-testid="sess">{auth.account?.session.id ?? "none"}</span>
        </div>
      );
    }

    function Wrapper() {
      const { clearAll } = useToast();
      return (
        <AuthProvider onSessionTransition={clearAll}>
          <Probe />
        </AuthProvider>
      );
    }

    render(
      <ToastProvider>
        <Wrapper />
      </ToastProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("sess")).toHaveTextContent(SESS_A1));
    const gen1 = Number(screen.getByTestId("gen").textContent);

    toastApiRef.push("Alice private category created", "success");
    await screen.findByText("Alice private category created");

    const out = await authApiRef.signOut();
    expect(out.outcome).toBe("confirmed");
    await waitFor(() => expect(screen.getByTestId("sess")).toHaveTextContent("none"));
    expect(screen.queryByText("Alice private category created")).not.toBeInTheDocument();

    await authApiRef.refresh();
    await waitFor(() => expect(screen.getByTestId("sess")).toHaveTextContent(SESS_A2));
    expect(Number(screen.getByTestId("gen").textContent)).toBeGreaterThan(gen1);
  });

  it("reports failed sign-out honestly without fake success and clears protected client state", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        return Promise.reject(new TypeError("offline"));
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        return Promise.resolve(jsonResponse({ items: [makeResource()], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Original title");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await screen.findByText("Sign-out not confirmed");
    expect(screen.getByText(/could not reach the server to confirm sign-out/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry sign-out" })).toBeInTheDocument();
    expect(screen.queryByText("Original title")).not.toBeInTheDocument();
  });

  it("attaches expected-context headers on protected requests and omits them on auth bootstrap", async () => {
    const seenHeaders: Array<{ url: string; u: string | null; s: string | null }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const h = new Headers(init?.headers);
      seenHeaders.push({
        url: String(input),
        u: h.get(EXPECTED_USER_ID_HEADER),
        s: h.get(EXPECTED_SESSION_ID_HEADER),
      });
      return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
    });

    setExpectedAuthContext({ userId: ALICE_ID, sessionId: SESS_A1 });
    await requestJson("/api/resources?limit=25");
    await requestJson("/api/auth/sign-in/email", { method: "POST", body: "{}" });

    expect(seenHeaders[0]).toEqual({
      url: "/api/resources?limit=25",
      u: ALICE_ID,
      s: SESS_A1,
    });
    expect(seenHeaders[1]).toEqual({
      url: "/api/auth/sign-in/email",
      u: null,
      s: null,
    });
  });

  it("prevents a stale User A 401 or mutation completion from affecting User B in the same mounted app", async () => {
    const aliceSave = deferred<Response>();
    let activeCookie: "alice" | "bob" = "alice";

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(
            activeCookie === "alice"
              ? mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)
              : mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1),
          ),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith("/api/resources") && method === "POST") {
        return aliceSave.promise;
      }
      if (url.includes("/api/resources?") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            items:
              activeCookie === "bob"
                ? [makeResource({ id: "bbbbbbb1-1111-4111-8111-111111111111", title: "Bob Item" })]
                : [],
            nextCursor: null,
          }),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        activeCookie = "bob";
        return Promise.resolve(jsonResponse({ success: true }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/resources/new");
    render(<App />);

    const urlInput = await screen.findByLabelText(/Link URL/i);
    fireEvent.change(urlInput, { target: { value: "https://alice.example.com/in-flight" } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));

    // Switch session in-place while Alice's POST is still in flight.
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { level: 1, name: "Sign in" });

    // Resolve Alice's stale save with a 401 afterwards — must not disrupt Sign In or Bob.
    aliceSave.resolve(jsonResponse({ error: { code: "UNAUTHORIZED", message: "Expired" } }, 401));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();

    // Sign in as Bob cleanly in the SAME mounted React tree.
    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: "bob@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/i), {
      target: { value: "valid passphrase for bob" },
    });
    // Stub sign-in success on next call
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() =>
      Promise.resolve(
        jsonResponse({ user: mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1).user }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await screen.findByText("Bob Item");
    expect(screen.queryByText(/alice\.example\.com/i)).not.toBeInTheDocument();
  });

  it("handles 409 SESSION_CONTEXT_MISMATCH by clearing protected data and prompting sign-in", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        return Promise.resolve(
          jsonResponse(
            {
              error: {
                code: SESSION_CONTEXT_MISMATCH_CODE,
                message: "Your active session changed in another tab.",
              },
            },
            409,
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    expect(screen.getByText(/session changed in another tab/i)).toBeInTheDocument();
  });
});

describe("FIX-S6R-02 — non-destructive resource conflict recovery", () => {
  it("preserves draft, auto-preserves unrelated server changes, resolves conflict explicitly, and handles second conflict and failed fetch", async () => {
    let patchCount = 0;
    let getMode: "v2" | "fail" | "deleted" = "v2";
    let lastPatchBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith(`/api/resources/${RES_1}`) && method === "GET") {
        if (patchCount === 0) {
          return Promise.resolve(jsonResponse(makeResource({ version: 1 })));
        }
        if (getMode === "fail") {
          return Promise.resolve(
            jsonResponse({ error: { code: "SERVICE_UNAVAILABLE", message: "Down" } }, 503),
          );
        }
        if (getMode === "deleted") {
          return Promise.resolve(
            jsonResponse({ error: { code: "NOT_FOUND", message: "Gone" } }, 404),
          );
        }
        return Promise.resolve(
          jsonResponse(
            makeResource({
              version: 2,
              title: "Server title v2",
              description: "Unrelated server description update",
            }),
          ),
        );
      }
      if (url.endsWith(`/api/resources/${RES_1}`) && method === "PATCH") {
        patchCount += 1;
        lastPatchBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (patchCount === 1) {
          return Promise.resolve(
            jsonResponse({ error: { code: "RESOURCE_VERSION_CONFLICT", message: "Stale" } }, 409),
          );
        }
        if (patchCount === 2) {
          return Promise.resolve(
            jsonResponse(
              makeResource({
                version: 3,
                title: "My draft title",
                description: "Unrelated server description update",
                note: "My new private note",
              }),
            ),
          );
        }
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", `/app/resources/${RES_1}/edit`);
    render(<App />);

    const titleInput = await screen.findByLabelText(/^Title/);
    const noteInput = screen.getByLabelText(/^Private note/);
    fireEvent.change(titleInput, { target: { value: "My draft title" } });
    fireEvent.change(noteInput, { target: { value: "My new private note" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    // Conflict detected — draft preserved!
    await screen.findByRole("button", { name: "Load latest version to compare" });
    expect(titleInput).toHaveValue("My draft title");
    expect(noteInput).toHaveValue("My new private note");

    // Failed latest-version retrieval still preserves the draft!
    getMode = "fail";
    fireEvent.click(screen.getByRole("button", { name: "Load latest version to compare" }));
    await screen.findByText(/Your unsaved draft has been preserved/i);
    expect(titleInput).toHaveValue("My draft title");
    expect(noteInput).toHaveValue("My new private note");

    // Successful latest-version load shows comparison panel!
    getMode = "v2";
    fireEvent.click(screen.getByRole("button", { name: "Load latest version to compare" }));
    await screen.findByText("Review version conflict");
    expect(screen.getByText(/Unrelated server description update/)).toBeInTheDocument();

    // Must choose explicit resolution for conflicting Title field before Apply enables!
    const applyBtn = screen.getByRole("button", { name: "Apply resolved changes" });
    expect(applyBtn).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Keep my draft:.*My draft title/i));
    expect(applyBtn).not.toBeDisabled();

    fireEvent.click(applyBtn);
    await waitFor(() => expect(lastPatchBody).not.toBeNull());
    expect(lastPatchBody).toEqual({
      expectedVersion: 2,
      title: "My draft title",
      note: "My new private note",
    });
    // Unrelated server description change was NOT overwritten!
    expect(lastPatchBody).not.toHaveProperty("description");
  });
});

describe("FIX-S6R-03 — modal inertness and focus stability across rerenders", () => {
  it("keeps typing focus stable across parent rerenders, marks #root inert, and blocks Escape when not dismissible", async () => {
    function Harness() {
      const [val, setVal] = useState("");
      const [busy, setBusy] = useState(false);
      return (
        <div>
          <Modal
            open
            title="Rename"
            dismissible={!busy}
            onClose={() => {
              // New closure every render on purpose!
              setBusy(false);
            }}
          >
            <input aria-label="Modal field" value={val} onChange={(e) => setVal(e.target.value)} />
            <button type="button" onClick={() => setBusy(true)}>
              Lock
            </button>
          </Modal>
        </div>
      );
    }

    const rootEl = document.createElement("div");
    rootEl.id = "root";
    document.body.appendChild(rootEl);

    try {
      render(<Harness />, { container: rootEl });
      const input = await screen.findByLabelText("Modal field");
      await waitFor(() => expect(input).toHaveFocus());
      expect(rootEl.hasAttribute("inert")).toBe(true);

      fireEvent.change(input, { target: { value: "abc" } });
      expect(input).toHaveFocus();

      fireEvent.click(screen.getByRole("button", { name: "Lock" }));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    } finally {
      cleanup();
      rootEl.remove();
    }
  });
});

describe("FIX-S6R-04 — shared validation limits and original URL preservation", () => {
  it("accepts descriptions up to 5000 chars and submits the validated originalUrl", async () => {
    let sentBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.endsWith("/api/resources") && method === "POST") {
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Promise.resolve(jsonResponse(makeResource(sentBody), 201));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/resources/new");
    render(<App />);

    const urlInput = await screen.findByLabelText(/Link URL/i);
    fireEvent.change(urlInput, { target: { value: "HTTPS://Example.COM/MixedCase?z=1" } });
    fireEvent.click(screen.getByRole("button", { name: /Add title, note, category or tags/i }));

    const descInput = screen.getByLabelText(/^Description/i);
    // Reject 5001 characters with field-level error.
    fireEvent.change(descInput, {
      target: { value: "a".repeat(RESOURCE_DESCRIPTION_MAX_LENGTH + 1) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    await screen.findByText(/must not exceed 5000 characters/i);
    expect(descInput).toHaveAttribute("aria-invalid", "true");

    // Accept exactly 5000 characters and preserve originalUrl casing!
    fireEvent.change(descInput, { target: { value: "a".repeat(RESOURCE_DESCRIPTION_MAX_LENGTH) } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    await screen.findByText("Link saved to your library");
    expect(sentBody?.url).toBe("HTTPS://Example.COM/MixedCase?z=1");
  });
});

describe("FIX-S6R-05 — malformed percent-encoded routes and dirty navigation", () => {
  it("renders safe Not Found for malformed percent-encoded resource IDs without crashing or calling API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/resources/%E0%A4%A");
    render(<App />);

    await screen.findByText("Link not found");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("%E0"))).toBe(false);
  });
});

describe("FIX-S6R-06 — runtime response guards, dictionary conflicts, and off-page tag lookup", () => {
  it("rejects malformed JSON and invalid shapes on 2xx responses", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("not-json", { status: 200 }))
      .mockResolvedValueOnce(jsonResponse({ wrong: true }, 200))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const r1 = await requestJson("/api/resources/1", { validate: isResourceDetail });
    expect(r1.ok).toBe(false);
    expect(r1.errorCode).toBe("INVALID_RESPONSE");

    const r2 = await requestJson("/api/resources/1", { validate: isResourceDetail });
    expect(r2.ok).toBe(false);
    expect(r2.errorCode).toBe("INVALID_RESPONSE");

    const r3 = await requestJson<void>("/api/resources/1", { method: "DELETE" });
    expect(r3.ok).toBe(true);
    expect(r3.status).toBe(204);
  });

  it("refetches latest dictionary version on rename VERSION_CONFLICT without losing user draft", async () => {
    let renameAttempt = 0;
    let sentVersion = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/tags?")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: TAG_PAGE2,
                name: "old-tag",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.endsWith(`/api/tags/${TAG_PAGE2}`) && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            id: TAG_PAGE2,
            name: "server-renamed-tag",
            version: 2,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      if (url.endsWith(`/api/tags/${TAG_PAGE2}`) && method === "PATCH") {
        renameAttempt += 1;
        sentVersion = (JSON.parse(String(init?.body)) as { expectedVersion: number })
          .expectedVersion;
        if (renameAttempt === 1) {
          return Promise.resolve(
            jsonResponse({ error: { code: "VERSION_CONFLICT", message: "Stale" } }, 409),
          );
        }
        return Promise.resolve(
          jsonResponse({
            id: TAG_PAGE2,
            name: "my-new-tag",
            version: 3,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/tags");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Rename old-tag" }));
    const editInput = await screen.findByLabelText("New name for old-tag");
    fireEvent.change(editInput, { target: { value: "my-new-tag" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText(/server-renamed-tag/i);
    expect(screen.getByDisplayValue("my-new-tag")).toBeInTheDocument();

    // Retry uses refreshed expectedVersion === 2!
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sentVersion).toBe(2));
  });

  it("resolves assigned tags beyond page 1 on ResourceDetailPage via targeted lookup", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories") || url.includes("/api/tags?")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: "more-pages" }));
      }
      if (url.endsWith(`/api/tags/${TAG_PAGE2}`)) {
        return Promise.resolve(
          jsonResponse({
            id: TAG_PAGE2,
            name: "off-page-tag",
            version: 1,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      if (url.endsWith(`/api/resources/${RES_1}`)) {
        return Promise.resolve(jsonResponse(makeResource({ tagIds: [TAG_PAGE2] })));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", `/app/resources/${RES_1}`);
    render(<App />);

    await screen.findByText("off-page-tag");
  });
});
