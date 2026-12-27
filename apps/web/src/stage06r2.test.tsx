import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
  SESSION_CONTEXT_MISMATCH_CODE,
} from "@saved-resources/shared/constants";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

// Preload lazy route modules once so cold Vitest transforms do not exhaust
// default 1000ms findBy waits during contended parallel coverage runs.
beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/PublicPages.js"),
    import("./pages/DashboardPage.js"),
    import("./pages/LibraryPage.js"),
    import("./pages/DictionaryPages.js"),
    import("./pages/ResourceDetailPage.js"),
    import("./pages/SaveResourcePage.js"),
    import("./pages/EditResourcePage.js"),
  ]);
});
import {
  authApi,
  captureExpectedAuthContext,
  requestJson,
  setExpectedAuthContext,
  type MePayload,
} from "./api.js";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const SESS_A1 = "sess-a1-11111111";
const SESS_A2 = "sess-a2-22222222";
const SESS_B1 = "sess-b1-33333333";
const RES_1 = "aaaaaaa1-1111-4111-8111-111111111111";
const RES_2 = "aaaaaaa2-2222-4222-8222-222222222222";
const RES_3 = "aaaaaaa3-3333-4333-8333-333333333333";
const CAT_1 = "ccccccc1-1111-4111-8111-111111111111";
const CAT_2 = "ccccccc2-2222-4222-8222-222222222222";
const TAG_1 = "ddddddd1-1111-4111-8111-111111111111";
const TAG_2 = "ddddddd2-2222-4222-8222-222222222222";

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
    title: "Resource One",
    description: "Description One",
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

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  static posted: Array<{ name: string; data: unknown }> = [];
  readonly name: string;
  onmessage: ((ev: MessageEvent<unknown>) => void) | null = null;
  closed = false;

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  postMessage(data: unknown) {
    FakeBroadcastChannel.posted.push({ name: this.name, data });
    for (const inst of FakeBroadcastChannel.instances) {
      if (inst !== this && !inst.closed && inst.name === this.name) {
        inst.onmessage?.(new MessageEvent("message", { data }));
      }
    }
  }

  close() {
    this.closed = true;
    FakeBroadcastChannel.instances = FakeBroadcastChannel.instances.filter((i) => i !== this);
  }

  static reset() {
    FakeBroadcastChannel.instances = [];
    FakeBroadcastChannel.posted = [];
  }
}

const originalBroadcastChannel = globalThis.BroadcastChannel;

afterEach(() => {
  cleanup();
  setExpectedAuthContext(null, 0);
  vi.restoreAllMocks();
  FakeBroadcastChannel.reset();
  if (originalBroadcastChannel) {
    globalThis.BroadcastChannel = originalBroadcastChannel;
  } else {
    delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  }
  window.history.replaceState(null, "", "/");
  document.getElementById("root")?.removeAttribute("inert");
  document.body.style.overflow = "";
});

describe("FIX-S6R2-01 — session lifecycle consistency", () => {
  it("broadcasts signed-in only after SignInPage establishes session via /api/me, not on ordinary refresh", async () => {
    FakeBroadcastChannel.reset();
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;

    let signedIn = false;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        if (!signedIn) {
          return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
        }
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.endsWith("/api/auth/sign-in/email")) {
        signedIn = true;
        return Promise.resolve(
          jsonResponse({
            user: mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1).user,
          }),
        );
      }
      if (
        url.includes("/api/categories") ||
        url.includes("/api/tags") ||
        url.includes("/api/resources?")
      ) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/sign-in");
    render(<App />);

    await screen.findByRole("heading", { level: 1, name: "Sign in" });
    expect(FakeBroadcastChannel.posted).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: "alice@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText(/^Password/i), {
      target: { value: "valid passphrase for alice" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await screen.findByRole("heading", { level: 1, name: "Dashboard" });
    expect(
      FakeBroadcastChannel.posted.filter((p) => (p.data as { type?: string }).type === "signed-in"),
    ).toHaveLength(1);
  });

  it("does not re-broadcast signed-in when receiving a BroadcastChannel message", async () => {
    FakeBroadcastChannel.reset();
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1)),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    function Probe() {
      const auth = useAuth();
      return <span data-testid="user">{auth.account?.user.id ?? "none"}</span>;
    }
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent(BOB_ID));

    const sender = new FakeBroadcastChannel("savedue-auth-events");
    sender.postMessage({ type: "signed-in", at: Date.now() });
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent(BOB_ID));
    sender.close();

    // Only the single external message was posted; receiver never looped/re-broadcast.
    expect(FakeBroadcastChannel.posted).toHaveLength(1);
  });

  it("bumping generation on same-user re-login through SignInPage and works without BroadcastChannel", async () => {
    delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;

    let sessionId = SESS_A1;
    let meCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        meCalls += 1;
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", sessionId)),
        );
      }
      if (url.endsWith("/api/auth/sign-in/email")) {
        sessionId = SESS_A2;
        return Promise.resolve(
          jsonResponse({
            user: mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A2).user,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    let authRef!: ReturnType<typeof useAuth>;
    function Probe() {
      const auth = useAuth();
      useEffect(() => {
        authRef = auth;
      }, [auth]);
      return <span data-testid="gen">{auth.sessionGeneration}</span>;
    }
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(meCalls).toBe(1));
    const gen1 = Number(screen.getByTestId("gen").textContent);

    await authRef.refresh({ broadcastOnSignIn: true });
    await waitFor(() =>
      expect(Number(screen.getByTestId("gen").textContent)).toBeGreaterThan(gen1),
    );
  });

  it("treats delayed User A sign-out completing after User B login as stale without clearing User B", async () => {
    FakeBroadcastChannel.reset();
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;

    const aliceSignOutDeferred = deferred<Response>();
    let activeUser: "alice" | "bob" = "alice";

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
      if (url.endsWith("/api/auth/sign-out")) {
        return aliceSignOutDeferred.promise;
      }
      if (url.includes("/api/categories") || url.includes("/api/tags")) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      if (url.includes("/api/resources?")) {
        return Promise.resolve(
          jsonResponse({
            items:
              activeUser === "bob" ? [makeResource({ id: RES_2, title: "Bob Private Link" })] : [],
            nextCursor: null,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alice");

    // Start Alice's sign-out via AppShell button.
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    // Before Alice's sign-out responds, another tab signs in as Bob.
    activeUser = "bob";
    const otherTab = new FakeBroadcastChannel("savedue-auth-events");
    otherTab.postMessage({ type: "signed-in", at: Date.now() });
    otherTab.close();

    await screen.findByText("Bob Private Link");

    // Now Alice's delayed sign-out resolves with 500 failure — MUST NOT clear Bob,
    // navigate to /sign-in, show signOutWarning, or broadcast "signed-out".
    aliceSignOutDeferred.resolve(
      jsonResponse({ error: { code: "INTERNAL", message: "boom" } }, 500),
    );
    await new Promise((r) => setTimeout(r, 30));

    expect(screen.getByText("Bob Private Link")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Sign in" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sign-out not confirmed")).not.toBeInTheDocument();
    expect(
      FakeBroadcastChannel.posted.filter(
        (p) => (p.data as { type?: string }).type === "signed-out",
      ),
    ).toHaveLength(0);
  });

  it("treats HTTP 403 on sign-out as failed (not already_invalid) and keeps warning across focus events", async () => {
    FakeBroadcastChannel.reset();
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;

    let meCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        meCalls += 1;
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        return Promise.resolve(
          jsonResponse({ error: { code: "FORBIDDEN_ORIGIN", message: "Rejected" } }, 403),
        );
      }
      if (
        url.includes("/api/categories") ||
        url.includes("/api/tags") ||
        url.includes("/api/resources?")
      ) {
        return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const nowSpy = vi.spyOn(Date, "now");
    let now = 10_000;
    nowSpy.mockImplementation(() => now);

    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alice");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByText("Sign-out not confirmed");
    expect(screen.getByText(/rejected the sign-out request/i)).toBeInTheDocument();
    expect(
      FakeBroadcastChannel.posted.filter(
        (p) => (p.data as { type?: string }).type === "signed-out",
      ),
    ).toHaveLength(0);

    // Advance time well past REVALIDATE_MIN_INTERVAL_MS and fire focus + visibilitychange.
    const meCallsBeforeFocus = meCalls;
    now += 30_000;
    fireEvent.focus(window);
    fireEvent(document, new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 30));

    expect(meCalls).toBe(meCallsBeforeFocus);
    expect(screen.getByText("Sign-out not confirmed")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
  });

  it("treats HTTP 401 on sign-out as already_invalid and HTTP 409 mismatch as failed without broadcast", async () => {
    FakeBroadcastChannel.reset();
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;

    let signOutStatus = 409;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.endsWith("/api/auth/sign-out")) {
        if (signOutStatus === 409) {
          return Promise.resolve(
            jsonResponse(
              { error: { code: SESSION_CONTEXT_MISMATCH_CODE, message: "Changed" } },
              409,
            ),
          );
        }
        return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    let authRef!: ReturnType<typeof useAuth>;
    function Probe() {
      const auth = useAuth();
      useEffect(() => {
        authRef = auth;
      }, [auth]);
      return <span data-testid="warn">{auth.signOutWarning ?? ""}</span>;
    }
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(authRef.status).toBe("authenticated"));

    const mismatchRes = await authRef.signOut();
    expect(mismatchRes.outcome).toBe("failed");
    expect(mismatchRes.message).toMatch(/did not sign out that newer session/i);
    expect(FakeBroadcastChannel.posted).toHaveLength(0);

    signOutStatus = 401;
    const retryRes = await authRef.signOut();
    expect(retryRes.outcome).toBe("already_invalid");
    await waitFor(() => expect(screen.getByTestId("warn")).toHaveTextContent(""));
    expect(
      FakeBroadcastChannel.posted.filter(
        (p) => (p.data as { type?: string }).type === "signed-out",
      ),
    ).toHaveLength(1);
  });

  it("rejects stale captured context before fetch() and keeps bootstrap auth endpoints context-free", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ status: true }));

    setExpectedAuthContext({ userId: ALICE_ID, sessionId: SESS_A1 }, 1);
    const captured = captureExpectedAuthContext();
    expect(captured).toEqual({ userId: ALICE_ID, sessionId: SESS_A1, generation: 1 });

    // Switch active session to Bob before queued operation dispatches.
    setExpectedAuthContext({ userId: BOB_ID, sessionId: SESS_B1 }, 2);

    const staleRes = await requestJson("/api/resources", {
      method: "POST",
      expectedContext: { userId: captured!.userId, sessionId: captured!.sessionId },
      expectedGeneration: captured!.generation,
      body: JSON.stringify({ url: "https://alice.example.com/stale" }),
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.errorCode).toBe("STALE_SESSION_CONTEXT");
    expect(staleRes.aborted).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Context-free auth bootstrap endpoints still dispatch without expected-context headers.
    await authApi.getMe();
    await authApi.signIn({ email: "bob@example.invalid", password: "valid passphrase" });
    await authApi.register({
      name: "New",
      email: "new@example.invalid",
      password: "valid passphrase",
    });
    await authApi.resendVerification("new@example.invalid");
    await authApi.requestPasswordReset("new@example.invalid");
    await authApi.resetPassword({ token: "tok", newPassword: "valid passphrase" });

    for (const [, init] of fetchSpy.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get(EXPECTED_USER_ID_HEADER)).toBeNull();
      expect(headers.get(EXPECTED_SESSION_ID_HEADER)).toBeNull();
    }
  });
});

describe("FIX-S6R2-03 — pagination, delete/rename, bulk ops, and second conflict recovery", () => {
  it("loads page 2 of resources, cancels and confirms individual delete", async () => {
    let deletedId: string | null = null;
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
      if (url.includes("/api/resources?limit=25&cursor=page2")) {
        return Promise.resolve(
          jsonResponse({
            items: [makeResource({ id: RES_2, title: "Page Two Link" })],
            nextCursor: null,
          }),
        );
      }
      if (url.includes("/api/resources?limit=25")) {
        return Promise.resolve(
          jsonResponse({
            items: deletedId ? [] : [makeResource({ id: RES_1, title: "Page One Link" })],
            nextCursor: "page2",
          }),
        );
      }
      if (url.endsWith(`/api/resources/${RES_1}`) && method === "DELETE") {
        deletedId = RES_1;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app");
    render(<App />);

    await screen.findByText("Page One Link");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Page Two Link");

    // Cancel delete -> item remains and DELETE never fires.
    fireEvent.click(screen.getByRole("button", { name: "Delete Page One Link" }));
    await screen.findByText("Delete this link?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(deletedId).toBeNull();
    expect(screen.getByText("Page One Link")).toBeInTheDocument();

    // Confirm delete -> DELETE fires.
    fireEvent.click(screen.getByRole("button", { name: "Delete Page One Link" }));
    await screen.findByText("Delete this link?");
    fireEvent.click(screen.getByRole("button", { name: "Delete link" }));
    await waitFor(() => expect(deletedId).toBe(RES_1));
  });

  it("paginates categories & tags and supports category rename and delete", async () => {
    let renameBody: Record<string, unknown> | null = null;
    let deletedCat: string | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.includes("/api/categories?limit=50&cursor=cat2")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: CAT_2,
                name: "Category Page 2",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.includes("/api/categories?limit=50")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: CAT_1,
                name: renameBody ? String(renameBody.name) : "Category One",
                version: renameBody ? 2 : 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: "cat2",
          }),
        );
      }
      if (url.endsWith(`/api/categories/${CAT_1}`) && method === "PATCH") {
        renameBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Promise.resolve(
          jsonResponse({
            id: CAT_1,
            name: String(renameBody.name),
            version: 2,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          }),
        );
      }
      if (url.endsWith(`/api/categories/${CAT_1}`) && method === "DELETE") {
        deletedCat = CAT_1;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (url.includes("/api/tags?limit=50&cursor=tag2")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: TAG_2,
                name: "tag-page-2",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.includes("/api/tags?limit=50")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: TAG_1,
                name: "tag-page-1",
                version: 1,
                createdAt: "2026-01-01T00:00:00Z",
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
            nextCursor: "tag2",
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", "/app/categories");
    render(<App />);
    await screen.findByText("Category One");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Category Page 2");

    fireEvent.click(screen.getByRole("button", { name: "Rename Category One" }));
    fireEvent.change(screen.getByLabelText("New name for Category One"), {
      target: { value: "Renamed Cat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(renameBody).toEqual({ name: "Renamed Cat", expectedVersion: 1 }));
    await screen.findByText("Renamed Cat");

    fireEvent.click(screen.getByRole("button", { name: "Delete Renamed Cat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete category" }));
    await waitFor(() => expect(deletedCat).toBe(CAT_1));

    // Switch to Tags and verify pagination beyond page 1.
    fireEvent.click(screen.getByRole("link", { name: "Tags" }));
    await screen.findByText("tag-page-1");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("tag-page-2");
  });

  function setupBulkTest() {
    const bulkPayloads: Array<Record<string, unknown>> = [];
    const state: { failNextBulk: "none" | "conflict" | "tag_limit" } = { failNextBulk: "none" };

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/me")) {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (url.endsWith("/api/notifications/unread-count")) {
        return Promise.resolve(jsonResponse({ unreadCount: 0 }));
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
                name: "research",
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
        return Promise.resolve(
          jsonResponse({
            items: [
              makeResource({ id: RES_1, title: "Alpha" }),
              makeResource({ id: RES_2, title: "Beta", version: 2 }),
            ],
            nextCursor: null,
          }),
        );
      }
      if (url.endsWith("/api/resources/bulk") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bulkPayloads.push(body);
        if (state.failNextBulk === "conflict") {
          state.failNextBulk = "none";
          return Promise.resolve(
            jsonResponse({ error: { code: "RESOURCE_VERSION_CONFLICT", message: "Stale" } }, 409),
          );
        }
        if (state.failNextBulk === "tag_limit") {
          state.failNextBulk = "none";
          return Promise.resolve(
            jsonResponse({ error: { code: "TAG_LIMIT", message: "Limit exceeded" } }, 429),
          );
        }
        return Promise.resolve(
          jsonResponse({
            action: body.action,
            requestedCount: 2,
            affectedCount: 2,
            unchangedCount: 0,
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    const selectBoth = () => {
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Beta" }));
    };

    return { bulkPayloads, state, selectBoth };
  }

  it("executes bulk category assignment and clearing", async () => {
    const { bulkPayloads, selectBoth } = setupBulkTest();
    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alpha");

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Category", exact: true }));
    fireEvent.change(await screen.findByRole("combobox", { name: "Category" }), {
      target: { value: CAT_1 },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply category" }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(1));
    expect(bulkPayloads[0]).toMatchObject({ action: "set-category", categoryId: CAT_1 });

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Category", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Apply category" }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(2));
    expect(bulkPayloads[1]).toMatchObject({ action: "set-category", categoryId: null });
  });

  it("executes bulk tag addition and removal", async () => {
    const { bulkPayloads, selectBoth } = setupBulkTest();
    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alpha");

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Add tags" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "research" }));
    fireEvent.click(screen.getByRole("button", { name: "Add selected tags" }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(1));
    expect(bulkPayloads[0]).toMatchObject({ action: "add-tags", tagIds: [TAG_1] });

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Remove tags" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "research" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove selected tags" }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(2));
    expect(bulkPayloads[1]).toMatchObject({ action: "remove-tags", tagIds: [TAG_1] });
  });

  it("executes bulk archive, restore, and confirmed delete", async () => {
    const { bulkPayloads, selectBoth } = setupBulkTest();
    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alpha");

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Archive", exact: true }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(1));
    expect(bulkPayloads[0]).toMatchObject({ action: "archive" });

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Restore", exact: true }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(2));
    expect(bulkPayloads[1]).toMatchObject({ action: "restore" });

    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
    await screen.findByText("Delete 2 selected links?");
    fireEvent.click(screen.getByRole("button", { name: "Delete 2" }));
    await waitFor(() => expect(bulkPayloads).toHaveLength(3));
    expect(bulkPayloads[2]).toMatchObject({ action: "delete" });
  });

  it("preserves selection and reports atomic conflict and TAG_LIMIT failures", async () => {
    const { bulkPayloads, state, selectBoth } = setupBulkTest();
    window.history.replaceState(null, "", "/app");
    render(<App />);
    await screen.findByText("Alpha");

    state.failNextBulk = "conflict";
    selectBoth();
    fireEvent.click(screen.getByRole("button", { name: "Archive", exact: true }));
    await screen.findByText(/Your selection has been kept while the list refreshes/i);
    expect(screen.getByText("2 selected", { exact: true })).toBeInTheDocument();

    state.failNextBulk = "tag_limit";
    fireEvent.click(screen.getByRole("button", { name: "Add tags" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "research" }));
    fireEvent.click(screen.getByRole("button", { name: "Add selected tags" }));
    await screen.findByText(/exceed the 20-tag limit.*No changes were applied/i);
    expect(bulkPayloads).toHaveLength(2);
  });

  it("handles a genuine second conflict and respects explicit Keep server value choice", async () => {
    let getCount = 0;
    const patchBodies: Array<Record<string, unknown>> = [];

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
      if (url.endsWith(`/api/resources/${RES_3}`) && method === "GET") {
        getCount += 1;
        if (getCount === 1) {
          return Promise.resolve(
            jsonResponse(makeResource({ id: RES_3, version: 1, title: "Title v1" })),
          );
        }
        if (getCount === 2) {
          return Promise.resolve(
            jsonResponse(
              makeResource({
                id: RES_3,
                version: 2,
                title: "Server Title v2",
                description: "Server Desc v2",
              }),
            ),
          );
        }
        return Promise.resolve(
          jsonResponse(
            makeResource({
              id: RES_3,
              version: 3,
              title: "Server Title v3",
              description: "Server Desc v3",
            }),
          ),
        );
      }
      if (url.endsWith(`/api/resources/${RES_3}`) && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        patchBodies.push(body);
        if (patchBodies.length <= 2) {
          return Promise.resolve(
            jsonResponse({ error: { code: "RESOURCE_VERSION_CONFLICT", message: "Stale" } }, 409),
          );
        }
        return Promise.resolve(
          jsonResponse(
            makeResource({
              id: RES_3,
              version: 4,
              title: "Server Title v3",
              description: "Server Desc v3",
              note: "Keep my note",
            }),
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });

    window.history.replaceState(null, "", `/app/resources/${RES_3}/edit`);
    render(<App />);

    const titleInput = await screen.findByLabelText(/^Title/);
    const noteInput = screen.getByLabelText(/^Private note/);
    fireEvent.change(titleInput, { target: { value: "My draft title" } });
    fireEvent.change(noteInput, { target: { value: "Keep my note" } });

    // First submit hits Conflict #1 (v1 -> v2).
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Load latest version to compare" }));
    await screen.findByText(/Server Title v2/);
    fireEvent.click(screen.getByLabelText(/Keep server value:.*Server Title v2/i));

    // Applying resolved choice hits genuine SECOND conflict (v2 -> v3).
    fireEvent.click(screen.getByRole("button", { name: "Apply resolved changes" }));
    await waitFor(() => expect(patchBodies).toHaveLength(2));
    expect(patchBodies[1]).toEqual({ expectedVersion: 2, note: "Keep my note" });
    await screen.findByRole("button", { name: "Load latest version to compare" });

    // Load v3, choose Keep server value for Title v3, apply -> PATCH v3 omits title and preserves server title!
    fireEvent.click(screen.getByRole("button", { name: "Load latest version to compare" }));
    await screen.findByText(/Server Title v3/);
    fireEvent.click(screen.getByLabelText(/Keep server value:.*Server Title v3/i));
    fireEvent.click(screen.getByRole("button", { name: "Apply resolved changes" }));

    await waitFor(() => expect(patchBodies).toHaveLength(3));
    expect(patchBodies[2]).toEqual({ expectedVersion: 3, note: "Keep my note" });
    expect(patchBodies[2]).not.toHaveProperty("title");
    expect(patchBodies[2]).not.toHaveProperty("description");
  });
});
