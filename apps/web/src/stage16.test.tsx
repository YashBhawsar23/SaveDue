import {
  EXPECTED_SESSION_ID_HEADER,
  EXPECTED_USER_ID_HEADER,
} from "@saved-resources/shared/constants";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExpectedAuthContext } from "./api.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { RelatedResourcesPanel } from "./components/resources/RelatedResourcesPanel.js";
import { queryKeys } from "./lib/query-keys.js";
import { invalidateRelatedResources } from "./lib/related-invalidation.js";
import { isRelatedResourcesResponse } from "./lib/response-guards.js";
import { RouterContext } from "./router-hooks.js";

const SRC_ID = "00000000-0000-4000-8000-000000000001";
const REL_ID = "00000000-0000-4000-8000-000000000002";
const CAT_ID = "00000000-0000-4000-8000-000000000003";
const TAG_ID = "00000000-0000-4000-8000-000000000004";

function makeValidPayload(overrides: Record<string, unknown> = {}) {
  return {
    sourceResourceId: SRC_ID,
    method: "deterministic_metadata_and_lexical",
    items: [
      {
        id: REL_ID,
        originalUrl: "https://example.com/pg-tuning",
        normalisedUrl: "https://example.com/pg-tuning",
        title: "PostgreSQL Query Tuning",
        categoryId: CAT_ID,
        tagIds: [TAG_ID],
        isFavourite: false,
        status: "active",
        progressStatus: "unreviewed",
        updatedAt: "2026-12-26T00:00:00.000Z",
        score: 9,
        sharedTagCount: 2,
        matchReasons: ["shared_tags", "same_category"],
      },
    ],
    ...overrides,
  };
}

function makeAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    status: "authenticated",
    account: {
      user: {
        id: "user-alice",
        name: "Alice",
        email: "alice@example.invalid",
        emailVerified: true,
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
      preferences: { timezone: "UTC", updatedAt: "2026-12-26T00:00:00.000Z" },
      session: {
        id: "sess-1",
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      },
    },
    sessionGeneration: 1,
    error: null,
    isCurrentSession: () => true,
    signOutWarning: null,
    clearSignOutWarning: () => undefined,
    retryCooldownSeconds: 0,
    refresh: async () => null,
    clearAccount: () => undefined,
    setAccount: () => undefined,
    signOut: async () => ({ outcome: "confirmed" }),
    handleContextMismatch: () => undefined,
    ...overrides,
  };
}

function renderWithProviders(
  ui: React.ReactElement,
  opts: {
    auth?: AuthContextValue;
    navigate?: (to: string, options?: Record<string, unknown>) => void;
    queryClient?: QueryClient;
  } = {},
) {
  const qc = opts.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={opts.auth ?? makeAuthValue()}>
          <RouterContext.Provider
            value={{
              location: { pathname: `/app/resources/${SRC_ID}`, search: "", historyScope: null },
              navigate: opts.navigate ?? (() => undefined),
              setActiveSearchScope: () => undefined,
            }}
          >
            {ui}
          </RouterContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  setExpectedAuthContext({ userId: "user-alice", sessionId: "sess-1" }, 1);
});

afterEach(() => {
  setExpectedAuthContext(null, 0);
  cleanup();
  vi.restoreAllMocks();
});

describe("Stage 16-R — isRelatedResourcesResponse runtime guard", () => {
  it("accepts valid payloads including supplementary Unicode titles within code-point limits", () => {
    expect(isRelatedResourcesResponse(makeValidPayload(), SRC_ID)).toBe(true);
    const emojiTitle = "📚".repeat(250); // 250 code points, 500 UTF-16 units
    const withEmoji = makeValidPayload();
    (withEmoji.items[0] as Record<string, unknown>).title = emojiTitle;
    expect(isRelatedResourcesResponse(withEmoji, SRC_ID)).toBe(true);
  });

  it("rejects mismatched source ID, invalid method/reasons, non-finite/non-positive scores, self-reference, oversized arrays, and >300 code-point titles", () => {
    expect(isRelatedResourcesResponse(makeValidPayload(), REL_ID)).toBe(false);
    expect(
      isRelatedResourcesResponse(makeValidPayload({ method: "semantic_vector" }), SRC_ID),
    ).toBe(false);

    const badReason = makeValidPayload();
    (badReason.items[0] as Record<string, unknown>).matchReasons = ["ai_magic"];
    expect(isRelatedResourcesResponse(badReason, SRC_ID)).toBe(false);

    const dupReason = makeValidPayload();
    (dupReason.items[0] as Record<string, unknown>).matchReasons = ["shared_tags", "shared_tags"];
    expect(isRelatedResourcesResponse(dupReason, SRC_ID)).toBe(false);

    const badScore = makeValidPayload();
    (badScore.items[0] as Record<string, unknown>).score = 0;
    expect(isRelatedResourcesResponse(badScore, SRC_ID)).toBe(false);

    const nanScore = makeValidPayload();
    (nanScore.items[0] as Record<string, unknown>).score = Number.NaN;
    expect(isRelatedResourcesResponse(nanScore, SRC_ID)).toBe(false);

    const selfRef = makeValidPayload();
    (selfRef.items[0] as Record<string, unknown>).id = SRC_ID;
    expect(isRelatedResourcesResponse(selfRef, SRC_ID)).toBe(false);

    const tooLongTitle = makeValidPayload();
    (tooLongTitle.items[0] as Record<string, unknown>).title = "a".repeat(301);
    expect(isRelatedResourcesResponse(tooLongTitle, SRC_ID)).toBe(false);

    const tooMany = makeValidPayload({
      items: Array.from({ length: 11 }, (_, idx) => ({
        ...makeValidPayload().items[0]!,
        id: `00000000-0000-4000-8000-0000000000${String(idx + 10).padStart(2, "0")}`,
      })),
    });
    expect(isRelatedResourcesResponse(tooMany, SRC_ID)).toBe(false);
  });
});

describe("Stage 16-R — Related-resource cache invalidation", () => {
  it("invalidates only the target owner's related-resource cache entries", async () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    qc.setQueryData(queryKeys.relatedResources("alice", SRC_ID), makeValidPayload());
    qc.setQueryData(queryKeys.relatedResources("bob", SRC_ID), makeValidPayload());

    await invalidateRelatedResources(qc, "alice");
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.relatedResourcesPrefix("alice"),
    });
    expect(qc.getQueryState(queryKeys.relatedResources("alice", SRC_ID))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(queryKeys.relatedResources("bob", SRC_ID))?.isInvalidated).toBe(false);
  });
});

describe("Stage 16-R — RelatedResourcesPanel", () => {
  it("passes AbortSignal, shows loading then populated honest non-AI suggestions", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(makeValidPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />);
    expect(screen.getByRole("status", { name: "Loading related links" })).toBeInTheDocument();

    expect(await screen.findByRole("link", { name: "PostgreSQL Query Tuning" })).toHaveAttribute(
      "href",
      `/app/resources/${REL_ID}`,
    );
    expect(screen.getByText(/no external AI/i)).toBeInTheDocument();
    expect(screen.getByText("2 shared tags")).toBeInTheDocument();
    expect(screen.getByText("Same category")).toBeInTheDocument();

    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.get(EXPECTED_USER_ID_HEADER)).toBe("user-alice");
    expect(headers.get(EXPECTED_SESSION_ID_HEADER)).toBe("sess-1");
  });

  it("renders a helpful empty state when no related resources match", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(makeValidPayload({ items: [] })), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />);
    expect(
      await screen.findByText(/No closely related active links found yet/i),
    ).toBeInTheDocument();
  });

  it("rejects malformed responses via error state instead of crashing or showing empty state", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify(
          makeValidPayload({ sourceResourceId: "00000000-0000-4000-8000-999999999999" }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />);
    expect(await screen.findByText("Could not load related links")).toBeInTheDocument();
    expect(
      screen.queryByText(/No closely related active links found yet/i),
    ).not.toBeInTheDocument();
  });

  it("handles current-session 401 expiry and ignores delayed previous-session 401 and success responses", async () => {
    const navigate = vi.fn();
    const clearAccount = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Expired" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const rendered = renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />, {
      auth: makeAuthValue({
        clearAccount: () => {
          clearAccount();
          // Mirror real AuthProvider: clearAccount invalidates the active session immediately.
          setExpectedAuthContext(null, 2);
          rendered.rerender(
            <QueryClientProvider client={qc}>
              <AuthContext.Provider
                value={makeAuthValue({
                  status: "unauthenticated",
                  account: null,
                  sessionGeneration: 2,
                })}
              >
                <RouterContext.Provider
                  value={{
                    location: {
                      pathname: `/app/resources/${SRC_ID}`,
                      search: "",
                      historyScope: null,
                    },
                    navigate,
                    setActiveSearchScope: () => undefined,
                  }}
                >
                  <RelatedResourcesPanel resourceId={SRC_ID} enabled />
                </RouterContext.Provider>
              </AuthContext.Provider>
            </QueryClientProvider>,
          );
        },
      }),
      navigate,
      queryClient: qc,
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(clearAccount).toHaveBeenCalledTimes(1);

    // Delayed 401 from superseded session must NOT clear or redirect the active session.
    setExpectedAuthContext({ userId: "user-alice", sessionId: "sess-1" }, 1);
    cleanup();
    const clearAccountOnDelayed401 = vi.fn();
    const navigateOnDelayed401 = vi.fn();
    let resolveDelayed401!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveDelayed401 = resolve;
        }),
    );
    let session401Current = true;
    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />, {
      auth: makeAuthValue({
        clearAccount: clearAccountOnDelayed401,
        isCurrentSession: () => session401Current,
      }),
      navigate: navigateOnDelayed401,
    });
    session401Current = false;
    resolveDelayed401(
      new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Old session" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(clearAccountOnDelayed401).not.toHaveBeenCalled();
    expect(navigateOnDelayed401).not.toHaveBeenCalled();

    // Delayed 200 from superseded session must NOT display stale data.
    cleanup();
    const clearAccountActive = vi.fn();
    let resolveDelayed!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveDelayed = resolve;
        }),
    );
    let sessionIsCurrent = true;
    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />, {
      auth: makeAuthValue({
        clearAccount: clearAccountActive,
        isCurrentSession: () => sessionIsCurrent,
      }),
    });
    sessionIsCurrent = false;
    resolveDelayed(
      new Response(JSON.stringify(makeValidPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(clearAccountActive).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "PostgreSQL Query Tuning" })).not.toBeInTheDocument();
  });

  it("does not retry cancelled requests or HTTP 429 responses", async () => {
    const fetch429 = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Slow down" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "30" },
      }),
    );

    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />);
    expect(await screen.findByText("Could not load related links")).toBeInTheDocument();
    expect(fetch429).toHaveBeenCalledTimes(1);

    cleanup();
    vi.restoreAllMocks();
    const fetchAbort = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new DOMException("Aborted", "AbortError"));
    renderWithProviders(<RelatedResourcesPanel resourceId={SRC_ID} enabled />);
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchAbort).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Could not load related links")).not.toBeInTheDocument();
  });

  it("invalidates all owner-scoped related caches on extraction completion without touching another account", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const otherOwnerResourceId = "00000000-0000-4000-8000-000000000099";
    qc.setQueryData(queryKeys.relatedResources("user-alice", otherOwnerResourceId), {
      ...makeValidPayload({ sourceResourceId: otherOwnerResourceId }),
    });
    qc.setQueryData(queryKeys.relatedResources("user-bob", SRC_ID), makeValidPayload());

    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(makeValidPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { rerender } = renderWithProviders(
      <RelatedResourcesPanel resourceId={SRC_ID} enabled extractionStatus="processing" />,
      { queryClient: qc },
    );
    await screen.findByRole("link", { name: "PostgreSQL Query Tuning" });

    rerender(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={makeAuthValue()}>
          <RouterContext.Provider
            value={{
              location: { pathname: `/app/resources/${SRC_ID}`, search: "", historyScope: null },
              navigate: () => undefined,
              setActiveSearchScope: () => undefined,
            }}
          >
            <RelatedResourcesPanel resourceId={SRC_ID} enabled extractionStatus="extracted" />
          </RouterContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.relatedResourcesPrefix("user-alice"),
      }),
    );
    expect(
      qc.getQueryState(queryKeys.relatedResources("user-alice", otherOwnerResourceId))
        ?.isInvalidated,
    ).toBe(true);
    expect(qc.getQueryState(queryKeys.relatedResources("user-bob", SRC_ID))?.isInvalidated).toBe(
      false,
    );
  });
});
