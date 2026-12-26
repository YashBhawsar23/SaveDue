import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExpectedAuthContext } from "./api.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { AppShell } from "./components/layout/AppShell.js";
import { setOwnerCapabilityActive } from "./lib/owner-api.js";
import { UserQueryProvider } from "./lib/query-client.js";
import { queryKeys } from "./lib/query-keys.js";
import { OwnerDashboardPage } from "./pages/OwnerDashboardPage.js";
import { RouterContext } from "./router-hooks.js";

function makeAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  const futureExpiry = new Date(Date.now() + 7 * 86_400_000).toISOString();
  return {
    status: "authenticated",
    account: {
      user: {
        id: "owner-u1",
        name: "Owner Account",
        email: "owner@example.invalid",
        emailVerified: true,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      preferences: { timezone: "UTC", updatedAt: "2026-12-01T00:00:00.000Z" },
      session: {
        id: "sess-owner-1",
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
        expiresAt: futureExpiry,
      },
      isOwner: true,
    },
    sessionGeneration: 1,
    error: null,
    isCurrentSession: (gen) => gen === 1,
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

function makeOverviewJson(total = 28) {
  return JSON.stringify({
    totalUsers: total,
    verifiedUsers: 21,
    unverifiedUsers: total - 21,
    newLast7Days: 5,
    newLast30Days: 14,
    asOf: "2026-12-26T12:00:00.000Z",
  });
}

function makeUsersJson(email: string, nextCursor: string | null = null) {
  return JSON.stringify({
    users: [
      {
        id: `u-${email}`,
        email,
        emailVerified: true,
        createdAt: "2026-12-25T09:00:00.000Z",
      },
    ],
    nextCursor,
    hasMore: Boolean(nextCursor),
  });
}

function renderWithProviders(
  ui: React.ReactElement,
  auth: AuthContextValue,
  navigate = vi.fn(),
  pathname = "/app/owner",
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const wrap = (nextUi: React.ReactElement, nextAuth: AuthContextValue, nextPath = pathname) => (
    <QueryClientProvider client={qc}>
      <AuthContext.Provider value={nextAuth}>
        <RouterContext.Provider
          value={{
            location: { pathname: nextPath, search: "", historyScope: null },
            navigate,
            setActiveSearchScope: () => undefined,
          }}
        >
          {nextUi}
        </RouterContext.Provider>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
  const utils = render(wrap(ui, auth));
  return {
    ...utils,
    qc,
    navigate,
    rerenderWithAuth: (nextAuth: AuthContextValue, nextUi = ui, nextPath = pathname) =>
      utils.rerender(wrap(nextUi, nextAuth, nextPath)),
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setExpectedAuthContext({ userId: "owner-u1", sessionId: "sess-owner-1" }, 1);
  setOwnerCapabilityActive(true);
});

afterEach(() => {
  setOwnerCapabilityActive(false);
  setExpectedAuthContext(null, 0);
  cleanup();
  vi.restoreAllMocks();
});

describe("Stage 17.1 & 17.1-R — Owner dashboard frontend & immediate revocation", () => {
  it("shows Owner navigation link strictly when server confirms isOwner=true", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ unreadCount: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const ownerAuth = makeAuthValue();
    renderWithProviders(
      <AppShell>
        <div>Body</div>
      </AppShell>,
      ownerAuth,
    );
    expect(screen.getByRole("link", { name: "Owner" })).toBeInTheDocument();

    cleanup();
    const regularAuth = makeAuthValue({
      account: { ...ownerAuth.account!, isOwner: false },
    });
    renderWithProviders(
      <AppShell>
        <div>Body</div>
      </AppShell>,
      regularAuth,
    );
    expect(screen.queryByRole("link", { name: "Owner" })).not.toBeInTheDocument();
  });

  it("Scenario 6: valid owner loads metrics, paginates, and writes nothing to browser storage", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/owner/overview")) {
        return new Response(makeOverviewJson(28), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("cursor=page2cursor")) {
        return new Response(makeUsersJson("second.page@example.invalid"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(makeUsersJson("first.page@example.invalid", "page2cursor"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    await waitFor(() => {
      expect(screen.getByText("28")).toBeInTheDocument();
      expect(screen.getAllByText("first.page@example.invalid").length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(screen.getAllByText("second.page@example.invalid").length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() => {
      expect(screen.getAllByText("first.page@example.invalid").length).toBeGreaterThanOrEqual(1);
    });

    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("Scenario 1 & 5: same-session isOwner true -> false hides data immediately, purges owner cache, preserves ordinary cache, and ordinary direct nav issues zero owner requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/owner/overview")) {
        return new Response(makeOverviewJson(42), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(makeUsersJson("secret.dir@example.invalid", "page2cursor"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const ownerAuth = makeAuthValue();
    const { qc, rerenderWithAuth } = renderWithProviders(<OwnerDashboardPage />, ownerAuth);
    qc.setQueryData(queryKeys.dashboard("owner-u1"), { kept: true });

    await waitFor(() => {
      expect(screen.getByText("42")).toBeInTheDocument();
      expect(screen.getAllByText("secret.dir@example.invalid").length).toBeGreaterThanOrEqual(1);
    });
    // Advance to page 2 so multiple paginated owner cache entries exist
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(qc.getQueriesData({ queryKey: queryKeys.owner("owner-u1") }).length).toBeGreaterThan(
        1,
      );
    });

    // Flip isOwner -> false on the exact same account & session
    setOwnerCapabilityActive(false);
    rerenderWithAuth(
      makeAuthValue({
        account: { ...ownerAuth.account!, isOwner: false },
      }),
    );

    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    expect(screen.queryByText("42")).not.toBeInTheDocument();
    expect(screen.queryByText("secret.dir@example.invalid")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(qc.getQueriesData({ queryKey: queryKeys.owner("owner-u1") })).toHaveLength(0);
    });
    // Ordinary user cache MUST remain untouched
    expect(qc.getQueryData(queryKeys.dashboard("owner-u1"))).toEqual({ kept: true });

    // Scenario 5: fresh direct navigation by ordinary user makes ZERO /api/owner/* requests
    cleanup();
    fetchSpy.mockClear();
    renderWithProviders(
      <OwnerDashboardPage />,
      makeAuthValue({ account: { ...ownerAuth.account!, isOwner: false } }),
    );
    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("Scenario 2 & 3: revocation while request is pending discards delayed successful response without repopulating cache", async () => {
    let resolveOverview!: (r: Response) => void;
    let resolveUsers!: (r: Response) => void;

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/owner/overview")) {
        return new Promise<Response>((resolve) => {
          resolveOverview = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveUsers = resolve;
      });
    });

    const ownerAuth = makeAuthValue();
    const { qc, rerenderWithAuth } = renderWithProviders(<OwnerDashboardPage />, ownerAuth);
    await waitFor(() => {
      expect(resolveOverview).toBeDefined();
      expect(resolveUsers).toBeDefined();
    });

    // Revoke capability WHILE requests are still in flight
    act(() => {
      setOwnerCapabilityActive(false);
    });
    rerenderWithAuth(
      makeAuthValue({
        account: { ...ownerAuth.account!, isOwner: false },
      }),
    );

    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();

    // Now delayed 200 OK responses arrive with sensitive data
    await act(async () => {
      resolveOverview(
        new Response(makeOverviewJson(999), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      resolveUsers(
        new Response(makeUsersJson("delayed.leak@example.invalid"), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(screen.queryByText("999")).not.toBeInTheDocument();
    expect(screen.queryByText("delayed.leak@example.invalid")).not.toBeInTheDocument();
    expect(qc.getQueriesData({ queryKey: queryKeys.owner("owner-u1") })).toHaveLength(0);
  });

  it("Scenario 4: revocation while outside /app/owner purges owner cache immediately before navigating back", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/owner/overview")) {
        return new Response(makeOverviewJson(55), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(makeUsersJson("cached.outside@example.invalid"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const ownerAuth = makeAuthValue();
    const wrapProvider = (isOwner: boolean, pathname: string) => (
      <AuthContext.Provider value={makeAuthValue({ account: { ...ownerAuth.account!, isOwner } })}>
        <RouterContext.Provider
          value={{
            location: { pathname, search: "", historyScope: null },
            navigate: () => undefined,
            setActiveSearchScope: () => undefined,
          }}
        >
          <UserQueryProvider
            sessionKey="owner-u1:sess-owner-1:1"
            userId="owner-u1"
            isOwner={isOwner}
          >
            {pathname === "/app/owner" ? <OwnerDashboardPage /> : <div>Dashboard</div>}
          </UserQueryProvider>
        </RouterContext.Provider>
      </AuthContext.Provider>
    );

    const { rerender } = render(wrapProvider(true, "/app/owner"));
    await waitFor(() => {
      expect(screen.getByText("55")).toBeInTheDocument();
    });

    // Navigate to another page while still owner
    rerender(wrapProvider(true, "/app/dashboard"));
    expect(screen.getByText("Dashboard")).toBeInTheDocument();

    // Revoke owner while on /app/dashboard
    rerender(wrapProvider(false, "/app/dashboard"));

    // Navigate back to /app/owner — stale data MUST NOT appear
    rerender(wrapProvider(false, "/app/owner"));
    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    expect(screen.queryByText("55")).not.toBeInTheDocument();
    expect(screen.queryByText("cached.outside@example.invalid")).not.toBeInTheDocument();
  });

  it("purges cached owner data immediately on 403 revocation and surfaces 503/429 states", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Owner required." } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );

    const { qc } = renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    await waitFor(() => {
      expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    });
    expect(qc.getQueryData(queryKeys.ownerOverview("owner-u1"))).toBeUndefined();

    cleanup();
    setOwnerCapabilityActive(true);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: "SERVICE_UNAVAILABLE", message: "DB unavailable" } }),
        { status: 503, headers: { "content-type": "application/json" } },
      ),
    );
    renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    await waitFor(() => {
      expect(screen.getByText("Service temporarily unavailable")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();

    cleanup();
    setOwnerCapabilityActive(true);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "15" },
      }),
    );
    renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    await waitFor(() => {
      expect(screen.getByText(/Please wait 15 seconds/i)).toBeInTheDocument();
    });
  });

  it("handles 401 expiry once and ignores delayed responses from a stale session generation", async () => {
    const clearAccount = vi.fn();
    const navigate = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Expired" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    renderWithProviders(<OwnerDashboardPage />, makeAuthValue({ clearAccount }), navigate);
    await waitFor(() => expect(clearAccount).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalled();

    cleanup();
    setOwnerCapabilityActive(true);
    const staleClearAccount = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Stale" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    renderWithProviders(
      <OwnerDashboardPage />,
      makeAuthValue({
        clearAccount: staleClearAccount,
        isCurrentSession: () => false,
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(staleClearAccount).not.toHaveBeenCalled();
  });

  it("FIX-02: loads valid owner dashboard and handles pending requests cleanly under React StrictMode", async () => {
    let overviewCalls = 0;
    let usersCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/owner/overview")) {
        overviewCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return new Response(makeOverviewJson(77), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      usersCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(makeUsersJson("strictmode.owner@example.invalid"), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <StrictMode>
        <QueryClientProvider client={qc}>
          <AuthContext.Provider value={makeAuthValue()}>
            <RouterContext.Provider
              value={{
                location: { pathname: "/app/owner", search: "", historyScope: null },
                navigate: () => undefined,
                setActiveSearchScope: () => undefined,
              }}
            >
              <OwnerDashboardPage />
            </RouterContext.Provider>
          </AuthContext.Provider>
        </QueryClientProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByText("77")).toBeInTheDocument();
      expect(screen.getAllByText("strictmode.owner@example.invalid").length).toBeGreaterThanOrEqual(
        1,
      );
    });
    expect(overviewCalls).toBeGreaterThanOrEqual(1);
    expect(usersCalls).toBeGreaterThanOrEqual(1);
  });

  it("FIX-02: does not reactivate revoked permission on remount or dispatch requests when capability is inactive", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Owner required." } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );

    const { unmount } = renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    await waitFor(() => {
      expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    });
    unmount();

    // Remount with stale account.isOwner=true after genuine 403 revocation -> zero requests!
    fetchSpy.mockClear();
    renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Explicit inactive capability state also prevents administrative request dispatch
    cleanup();
    setOwnerCapabilityActive(false);
    fetchSpy.mockClear();
    renderWithProviders(<OwnerDashboardPage />, makeAuthValue());
    expect(screen.getByText("Owner access unavailable")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
