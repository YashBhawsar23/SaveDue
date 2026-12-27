import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

beforeAll(async () => {
  await Promise.all([
    import("./components/layout/ProtectedShell.js"),
    import("./pages/PublicPages.js"),
    import("./pages/SaveResourcePage.js"),
    import("./pages/LibraryPage.js"),
    import("./pages/DashboardPage.js"),
  ]);
});
import { setExpectedAuthContext, type MePayload } from "./api.js";

const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BOB_ID = "22222222-2222-4222-8222-222222222222";
const SESS_A1 = "sess-a1-11111111";
const SESS_B1 = "sess-b1-33333333";
const RES_ALICE_LATE = "aaaaaaa9-1111-4111-8111-111111111111";
const RES_BOB = "bbbbbbb1-2222-4222-8222-222222222222";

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
    id: RES_BOB,
    originalUrl: "https://bob.example.com/item",
    normalisedUrl: "https://bob.example.com/item",
    title: "Bob Private Item",
    description: "Owned strictly by Bob",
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

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  setExpectedAuthContext(null, 0);
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  document.getElementById("root")?.removeAttribute("inert");
  document.body.style.overflow = "";
});

async function setupAlicePendingSaveThenSignInBob() {
  const aliceSave = deferred<Response>();
  let activeCookie: "alice" | "bob" | "none" = "alice";
  let bobResourceListFetches = 0;
  let signInCalled = false;
  const consoleErrors: unknown[][] = [];
  vi.spyOn(console, "error").mockImplementation((...args) => {
    consoleErrors.push(args);
  });

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/me")) {
      if (activeCookie === "alice") {
        return Promise.resolve(
          jsonResponse(mePayload(ALICE_ID, "Alice", "alice@example.invalid", SESS_A1)),
        );
      }
      if (activeCookie === "bob") {
        return Promise.resolve(
          jsonResponse(mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1)),
        );
      }
      return Promise.resolve(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
    }
    if (url.endsWith("/api/auth/sign-out")) {
      activeCookie = "none";
      return Promise.resolve(jsonResponse({ success: true }));
    }
    if (url.endsWith("/api/auth/sign-in/email")) {
      signInCalled = true;
      activeCookie = "bob";
      return Promise.resolve(
        jsonResponse({ user: mePayload(BOB_ID, "Bob", "bob@example.invalid", SESS_B1).user }),
      );
    }
    if (url.includes("/api/categories") || url.includes("/api/tags")) {
      return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
    }
    if (url.endsWith("/api/resources") && method === "POST") {
      return aliceSave.promise;
    }
    if (url.includes("/api/resources?") && method === "GET") {
      if (activeCookie === "bob") {
        bobResourceListFetches += 1;
        return Promise.resolve(jsonResponse({ items: [makeResource()], nextCursor: null }));
      }
      return Promise.resolve(jsonResponse({ items: [], nextCursor: null }));
    }
    return Promise.resolve(new Response(null, { status: 404 }));
  });

  // 1. Render authenticated as Alice on Save link page.
  window.history.replaceState(null, "", "/app/resources/new");
  render(<App />);
  const urlInput = await screen.findByLabelText(/Link URL/i);

  // 2–3. Initiate resource creation mutation and keep it pending.
  fireEvent.change(urlInput, { target: { value: "https://alice.example.com/late-secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Save link" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Saving/i })).toBeDisabled());

  // 4. Sign out as Alice.
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { level: 1, name: "Sign in" });

  // 5–7. Sign in as Bob in the SAME mounted application and verify Bob's UI is rendered.
  fireEvent.change(screen.getByLabelText(/Email address/i), {
    target: { value: "bob@example.invalid" },
  });
  fireEvent.change(screen.getByLabelText(/^Password/i), {
    target: { value: "valid passphrase for bob" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

  await screen.findByRole("heading", { level: 1, name: "Dashboard" });
  expect(window.location.pathname).toBe("/app/dashboard");
  fireEvent.click(screen.getByRole("link", { name: "Library" }));

  await screen.findByText("Bob Private Item");
  expect(signInCalled).toBe(true);
  expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeInTheDocument();
  expect(window.location.pathname).toBe("/app");

  return {
    aliceSave,
    getBobResourceListFetches: () => bobResourceListFetches,
    consoleErrors,
  };
}

describe("FIX-S6R3-02 — delayed resource mutation after authenticated account switch", () => {
  it("Scenario A: ignores Alice's late 201 success response after Bob is signed in and rendered", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const ctx = await setupAlicePendingSaveThenSignInBob();
      const fetchesBeforeLateResolve = ctx.getBobResourceListFetches();

      // 8. Resolve Alice's stale POST with a valid 201 success response AFTER Bob is authenticated.
      await act(async () => {
        ctx.aliceSave.resolve(
          jsonResponse(
            makeResource({
              id: RES_ALICE_LATE,
              originalUrl: "https://alice.example.com/late-secret",
              normalisedUrl: "https://alice.example.com/late-secret",
              title: "Alice Late Secret",
              description: "Must never enter Bob UI or cache",
            }),
            201,
          ),
        );
      });
      await flushMicrotasks();

      // Assertions: Bob remains authenticated, accurate, isolated, no stale toast/nav/invalidation.
      expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeInTheDocument();
      expect(screen.getByText("Bob Private Item")).toBeInTheDocument();
      expect(screen.queryByText("Alice Late Secret")).not.toBeInTheDocument();
      expect(screen.queryByText(/alice\.example\.com/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Link saved to your library/i)).not.toBeInTheDocument();
      expect(window.location.pathname).toBe("/app");
      expect(ctx.getBobResourceListFetches()).toBe(fetchesBeforeLateResolve);
      expect(unhandled).toEqual([]);
      expect(ctx.consoleErrors).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("Scenario B: ignores Alice's late HTTP 401 mutation response after Bob is signed in and rendered", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const ctx = await setupAlicePendingSaveThenSignInBob();
      const fetchesBeforeLateResolve = ctx.getBobResourceListFetches();

      // 8. Resolve Alice's stale POST with HTTP 401 AFTER Bob is authenticated and rendered.
      await act(async () => {
        ctx.aliceSave.resolve(
          jsonResponse(
            {
              error: {
                code: "UNAUTHORIZED",
                message: "Alice session expired",
              },
            },
            401,
          ),
        );
      });
      await flushMicrotasks();

      // Assertions: Bob stays signed in, stays on /app, cache intact, no stale error shown.
      expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { level: 1, name: "Sign in" })).not.toBeInTheDocument();
      expect(screen.getByText("Bob Private Item")).toBeInTheDocument();
      expect(screen.queryByText(/Alice session expired/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Your session has expired/i)).not.toBeInTheDocument();
      expect(window.location.pathname).toBe("/app");
      expect(ctx.getBobResourceListFetches()).toBe(fetchesBeforeLateResolve);
      expect(unhandled).toEqual([]);
      expect(ctx.consoleErrors).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
