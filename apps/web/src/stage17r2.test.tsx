import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { AppShell } from "./components/layout/AppShell.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { UserQueryProvider } from "./lib/query-client.js";
import { ResetPasswordPage, SignInPage } from "./pages/PublicPages.js";
import { UnsubscribePage } from "./pages/UnsubscribePage.js";
import { RouterProvider } from "./router.js";
import { useRouter } from "./router-hooks.js";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ME_ALICE = {
  user: {
    id: "u-alice",
    name: "Alice",
    email: "alice@example.invalid",
    emailVerified: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  preferences: { timezone: "UTC", updatedAt: "2026-01-01T00:00:00.000Z" },
  session: {
    id: "s-alice-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  },
};

const ME_BOB = {
  ...ME_ALICE,
  user: { ...ME_ALICE.user, id: "u-bob", name: "Bob", email: "bob@example.invalid" },
  session: { ...ME_ALICE.session, id: "s-bob-1" },
};

const ME_ALICE_EXPIRING = {
  ...ME_ALICE,
  session: { ...ME_ALICE.session, expiresAt: "2020-01-01T00:00:00.000Z" },
};

function ProtectedFixture() {
  const { account } = useAuth();
  const q = useQuery({
    queryKey: ["secret-note", account?.user.id ?? "none"],
    queryFn: async () => (account?.user.id === "u-alice" ? "ALICE_PRIVATE_NOTE" : "BOB_NOTE"),
    enabled: Boolean(account),
  });
  return <div data-testid="protected-secret">{q.data ?? "none"}</div>;
}

function Harness() {
  const { status, account, sessionGeneration, error, refresh } = useAuth();
  const { location, navigate } = useRouter();
  const sessionKey = account
    ? `${account.user.id}:${account.session.id}:${sessionGeneration}`
    : `unauth:${sessionGeneration}`;
  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <div data-testid="status">{status}</div>
      <div data-testid="user">{account?.user.id ?? "none"}</div>
      <div data-testid="gen">{sessionGeneration}</div>
      <div data-testid="auth-error">{error ?? ""}</div>
      <button type="button" onClick={() => void refresh()}>
        Revalidate
      </button>
      <button type="button" onClick={() => navigate("/sign-in")}>
        Go SignIn
      </button>
      {location.pathname === "/sign-in" ? (
        <SignInPage />
      ) : status === "authenticated" ? (
        <UserQueryProvider sessionKey={sessionKey}>
          <AppShell>
            <ProtectedFixture />
          </AppShell>
        </UserQueryProvider>
      ) : (
        <div data-testid="signed-out-view">Signed out</div>
      )}
    </div>
  );
}

function TokenNav() {
  const { navigate } = useRouter();
  return (
    <div>
      <button type="button" onClick={() => navigate("/unsubscribe?token=tokA")}>
        Unsub A
      </button>
      <button type="button" onClick={() => navigate("/unsubscribe?token=tokB")}>
        Unsub B
      </button>
      <button type="button" onClick={() => navigate("/reset-password?token=rstA")}>
        Reset A
      </button>
      <button type="button" onClick={() => navigate("/reset-password?token=rstB")}>
        Reset B
      </button>
    </div>
  );
}

void QueryClientProvider;

describe("Stage 17-R2 — Final Security & Lifecycle Regressions", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.history.replaceState(null, "", "/app/dashboard");
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("FIX-S17R2-01: explicit sign-in as Bob fails closed on 429/503/network, clears Alice data/cache immediately, broadcasts signed-in, and recovers cleanly", async () => {
    const broadcastEvents: unknown[] = [];
    class MockBroadcastChannel {
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
      postMessage(data: unknown) {
        broadcastEvents.push(data);
      }
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);

    let meMode: "alice" | "429" | "503" | "net" | "bob" = "alice";
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/sign-in/email")) return jsonResponse({ user: ME_BOB.user });
      if (url.includes("/api/notifications/unread-count"))
        return jsonResponse({ unreadCount: 0, serverTime: new Date().toISOString() });
      if (url.includes("/api/me")) {
        if (meMode === "alice") return jsonResponse(ME_ALICE);
        if (meMode === "bob") return jsonResponse(ME_BOB);
        if (meMode === "429")
          return jsonResponse(
            { error: { code: "RATE_LIMITED", message: "Too many requests." } },
            429,
            { "retry-after": "20" },
          );
        if (meMode === "503")
          return jsonResponse({ error: { code: "SERVICE_UNAVAILABLE", message: "Down." } }, 503);
        throw new TypeError("Failed to fetch");
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthProvider>
            <Harness />
          </AuthProvider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("user").textContent).toBe("u-alice");
      expect(screen.getByTestId("protected-secret").textContent).toBe("ALICE_PRIVATE_NOTE");
    });

    // Navigate to SignInPage while Alice is authenticated and test 429, 503, and network errors.
    fireEvent.click(screen.getByRole("button", { name: "Go SignIn" }));
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/sign-in"));

    for (const failMode of ["429", "503", "net"] as const) {
      meMode = failMode;
      fireEvent.change(screen.getByLabelText("Email address"), {
        target: { value: "bob@example.invalid" },
      });
      fireEvent.change(screen.getByLabelText("Password"), {
        target: { value: "CorrectHorse!BatteryStaple99" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

      await waitFor(() => {
        expect(screen.getByTestId("status").textContent).toBe("unauthenticated");
        expect(screen.getByTestId("user").textContent).toBe("none");
        expect(screen.getByTestId("path").textContent).toBe("/sign-in");
      });
      expect(screen.queryByText("ALICE_PRIVATE_NOTE")).toBeNull();
      expect(broadcastEvents.length).toBeGreaterThanOrEqual(1);
    }

    // Subsequent valid verification succeeds as Bob (never Alice).
    meMode = "bob";
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(screen.getByTestId("user").textContent).toBe("u-bob");
      expect(screen.getByTestId("protected-secret").textContent).toBe("BOB_NOTE");
      expect(screen.getByTestId("path").textContent).toBe("/app/dashboard");
    });
    expect(screen.queryByText("ALICE_PRIVATE_NOTE")).toBeNull();
  });

  it("FIX-S17R2-04: AppShell displays truthful non-blocking revalidation warning without false auto-retry claim and fails closed past session expiry", async () => {
    let mode: "alice" | "429" | "expiredAlice" = "alice";
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/notifications/unread-count"))
        return jsonResponse({ unreadCount: 0, serverTime: new Date().toISOString() });
      if (url.includes("/api/me")) {
        if (mode === "alice") return jsonResponse(ME_ALICE);
        if (mode === "expiredAlice") return jsonResponse(ME_ALICE_EXPIRING);
        return jsonResponse(
          { error: { code: "RATE_LIMITED", message: "Too many requests." } },
          429,
          { "retry-after": "30" },
        );
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthProvider>
            <Harness />
          </AuthProvider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("user").textContent).toBe("u-alice"));

    // Transient 429 during background revalidation shows honest warning inside AppShell.
    mode = "429";
    fireEvent.click(screen.getByRole("button", { name: "Revalidate" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
    });
    const alertEl = screen.getByRole("alert");
    expect(within(alertEl).getByText(/Session verification paused/i)).toBeTruthy();
    expect(within(alertEl).getByText(/Automatic revalidation is paused for 30s/i)).toBeTruthy();
    expect(within(alertEl).queryByText(/Retrying after 30s/i)).toBeNull();
    const retryBtn = within(alertEl).getByRole("button", {
      name: /Retry in 30s/i,
    }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(true);

    // Expired session establishment response is rejected immediately (fail-closed).
    mode = "expiredAlice";
    fireEvent.click(screen.getByRole("button", { name: "Go SignIn" }));
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/sign-in"));
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "alice@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "CorrectHorse!BatteryStaple99" },
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/sign-in/email")) return jsonResponse({ user: ME_ALICE.user });
      if (url.includes("/api/me")) return jsonResponse(ME_ALICE_EXPIRING);
      return jsonResponse({}, 404);
    }) as typeof fetch;
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("unauthenticated");
      expect(screen.getByTestId("user").textContent).toBe("none");
    });
  });

  it("FIX-S17R2-03: UnsubscribePage fences A -> B -> A so obsolete in-flight confirm success/failure never affects reopened A", async () => {
    window.history.replaceState(null, "", "/unsubscribe?token=tokA");
    const firstConfirm = deferred<Response>();
    let confirmCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/notifications/unsubscribe?token=")) {
        return jsonResponse({ valid: true });
      }
      if (url.endsWith("/api/notifications/unsubscribe") && init?.method === "POST") {
        confirmCalls += 1;
        if (confirmCalls === 1) return firstConfirm.promise;
        return jsonResponse({ unsubscribed: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <TokenNav />
          <UnsubscribePage />
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
      ).toBeTruthy();
    });

    // Start confirm on first visit to A, then navigate A -> B -> A before response arrives.
    fireEvent.click(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }));
    fireEvent.click(screen.getByRole("button", { name: "Unsub B" }));
    fireEvent.click(screen.getByRole("button", { name: "Unsub A" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
      ).toBeTruthy();
    });

    // Resolving the obsolete first-A confirm MUST NOT mark the reopened A visit as confirmed!
    await act(async () => {
      firstConfirm.resolve(jsonResponse({ unsubscribed: true }));
    });
    expect(screen.queryByText(/Unsubscribed from reminder emails/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i })).toBeTruthy();

    // Delayed failure from an obsolete A submission must NOT show an error on reopened A.
    const secondConfirm = deferred<Response>();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/notifications/unsubscribe?token=")) {
        return jsonResponse({ valid: true });
      }
      if (url.endsWith("/api/notifications/unsubscribe") && init?.method === "POST") {
        return secondConfirm.promise;
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    fireEvent.click(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }));
    fireEvent.click(screen.getByRole("button", { name: "Unsub B" }));
    fireEvent.click(screen.getByRole("button", { name: "Unsub A" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
      ).toBeTruthy();
    });
    await act(async () => {
      secondConfirm.resolve(
        jsonResponse({ error: { code: "INVALID_TOKEN", message: "OBSOLETE_ERROR" } }, 400),
      );
    });
    expect(screen.queryByText(/OBSOLETE_ERROR/i)).toBeNull();
  });

  it("FIX-S17R2-03: ResetPasswordPage fences A -> B -> A so obsolete in-flight reset success never navigates away from reopened A", async () => {
    window.history.replaceState(null, "", "/reset-password?token=rstA");
    const firstReset = deferred<Response>();
    let resetCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/reset-password") && init?.method === "POST") {
        resetCalls += 1;
        if (resetCalls === 1) return firstReset.promise;
        return jsonResponse({ status: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    function Probe() {
      const { location } = useRouter();
      return (
        <div>
          <div data-testid="rp-path">{location.pathname}</div>
          <TokenNav />
          <ResetPasswordPage />
        </div>
      );
    }

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <Probe />
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "VeryStrongPassphrase!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Update password/i }));

    // Navigate A -> B -> A while first reset request is still pending.
    fireEvent.click(screen.getByRole("button", { name: "Reset B" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset A" }));

    await act(async () => {
      firstReset.resolve(jsonResponse({ status: true }));
    });

    expect(screen.getByTestId("rp-path").textContent).toBe("/reset-password");
    expect(
      (screen.getByRole("button", { name: /Update password/i }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
