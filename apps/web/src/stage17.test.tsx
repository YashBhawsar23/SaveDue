import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExpectedAuthContext } from "./api.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { AiPreferencesCard } from "./components/account/AiPreferencesCard.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { AppShell } from "./components/layout/AppShell.js";
import { UserQueryProvider } from "./lib/query-client.js";
import { UnsubscribePage } from "./pages/UnsubscribePage.js";
import { RouterContext } from "./router-hooks.js";

function makeAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    status: "authenticated",
    account: {
      user: {
        id: "user-s17",
        name: "Alice S17",
        email: "alice@example.invalid",
        emailVerified: true,
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
      preferences: { timezone: "UTC", updatedAt: "2026-12-26T00:00:00.000Z" },
      session: {
        id: "sess-s17",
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

beforeEach(() => {
  setExpectedAuthContext({ userId: "user-s17", sessionId: "sess-s17" }, 1);
});

afterEach(() => {
  setExpectedAuthContext(null, 0);
  cleanup();
  vi.restoreAllMocks();
});

describe("Stage 17 — Browser security, error boundary, token scrubbing & 401 expiry", () => {
  it("SEC-S17-018: ErrorBoundary renders safe recovery UI without exposing stack traces", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Boom(): React.ReactElement {
      throw new Error("SECRET_INTERNAL_STACK_DETAIL_XYZ");
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
    expect(screen.queryByText(/SECRET_INTERNAL_STACK_DETAIL_XYZ/)).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it("SEC-S17-017: UnsubscribePage scrubs ?token= from address bar while preserving history state", async () => {
    window.history.replaceState({ __srIdx: 7 }, "", "/unsubscribe?token=secret-unsub-tok");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ valid: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <RouterContext.Provider
        value={{
          location: {
            pathname: "/unsubscribe",
            search: "?token=secret-unsub-tok",
            historyScope: null,
          },
          navigate: () => undefined,
          setActiveSearchScope: () => undefined,
        }}
      >
        <UnsubscribePage />
      </RouterContext.Provider>,
    );

    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.history.state).toEqual({ __srIdx: 7 });
  });

  it("SEC-S17-016: AiPreferencesCard surfaces load errors and AppShell handles 401 without retrying", async () => {
    const fetchErr = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Oops" } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc1}>
        <AuthContext.Provider value={makeAuthValue()}>
          <RouterContext.Provider
            value={{
              location: { pathname: "/app/account", search: "", historyScope: null },
              navigate: () => undefined,
              setActiveSearchScope: () => undefined,
            }}
          >
            <AiPreferencesCard />
          </RouterContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Unable to load AI preferences|Oops/i)).toBeInTheDocument();
    expect(fetchErr).toHaveBeenCalledTimes(1);

    cleanup();
    vi.restoreAllMocks();
    const fetch401 = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "Expired" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    const clearAccount = vi.fn();
    const navigate = vi.fn();
    const rendered = render(
      <UserQueryProvider sessionKey="user-s17:sess-s17:1">
        <AuthContext.Provider
          value={makeAuthValue({
            clearAccount: () => {
              clearAccount();
              setExpectedAuthContext(null, 2);
              rendered.rerender(
                <UserQueryProvider sessionKey="unauth:2">
                  <AuthContext.Provider
                    value={makeAuthValue({
                      status: "unauthenticated",
                      account: null,
                      sessionGeneration: 2,
                    })}
                  >
                    <RouterContext.Provider
                      value={{
                        location: { pathname: "/app/library", search: "", historyScope: null },
                        navigate,
                        setActiveSearchScope: () => undefined,
                      }}
                    >
                      <AppShell>
                        <div>child</div>
                      </AppShell>
                    </RouterContext.Provider>
                  </AuthContext.Provider>
                </UserQueryProvider>,
              );
            },
          })}
        >
          <RouterContext.Provider
            value={{
              location: { pathname: "/app/library", search: "", historyScope: null },
              navigate,
              setActiveSearchScope: () => undefined,
            }}
          >
            <AppShell>
              <div>child</div>
            </AppShell>
          </RouterContext.Provider>
        </AuthContext.Provider>
      </UserQueryProvider>,
    );
    await waitFor(() => expect(clearAccount).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(fetch401).toHaveBeenCalledTimes(1);
  });
});
