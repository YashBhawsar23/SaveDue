import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { AppShell } from "./components/layout/AppShell.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { UserQueryProvider } from "./lib/query-client.js";
import { ResetPasswordPage } from "./pages/PublicPages.js";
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

function makeMe(id: string, sessionId: string, expiresAtIso: string) {
  return {
    user: {
      id,
      name: id === "u-alice" ? "Alice" : "Bob",
      email: `${id}@example.invalid`,
      emailVerified: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    preferences: { timezone: "UTC", updatedAt: "2026-01-01T00:00:00.000Z" },
    session: {
      id: sessionId,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: expiresAtIso,
    },
  };
}

function TokenNav() {
  const { navigate } = useRouter();
  return (
    <div>
      <button type="button" onClick={() => navigate("/unsubscribe?token=tokB")}>
        Go Unsub B
      </button>
      <button type="button" onClick={() => navigate("/reset-password?token=rstB")}>
        Go Reset B
      </button>
      <button type="button" onClick={() => navigate("/reset-password?token=rstA")}>
        Go Reset A
      </button>
    </div>
  );
}

function AuthTimerHarness({ bobMe }: { bobMe: ReturnType<typeof makeMe> }) {
  const auth = useAuth();
  const sessionKey = auth.account
    ? `${auth.account.user.id}:${auth.account.session.id}:${auth.sessionGeneration}`
    : `unauth:${auth.sessionGeneration}`;
  return (
    <div>
      <div data-testid="status">{auth.status}</div>
      <div data-testid="user">{auth.account?.user.id ?? "none"}</div>
      <div data-testid="sess">{auth.account?.session.id ?? "none"}</div>
      <div data-testid="cooldown">{auth.retryCooldownSeconds}</div>
      <button type="button" onClick={() => void auth.refresh({ mode: "revalidate" })}>
        Revalidate
      </button>
      <button
        type="button"
        onClick={() => auth.setAccount(bobMe, { newGeneration: true, broadcast: false })}
      >
        Switch Bob
      </button>
      {auth.status === "authenticated" ? (
        <UserQueryProvider sessionKey={sessionKey}>
          <AppShell>
            <div data-testid="protected-body">PROTECTED_{auth.account?.user.id}</div>
          </AppShell>
        </UserQueryProvider>
      ) : (
        <div data-testid="public-body">SIGNED_OUT</div>
      )}
    </div>
  );
}

describe("Stage 17-R3 — StrictMode token lifecycles, session expiry timers & Retry-After cooldown", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.history.replaceState(null, "", "/unsubscribe?token=tokA");
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("FIX-S17R3-01: UnsubscribePage works cleanly under React StrictMode (initial valid lookup, confirm, token change, delayed obsolete lookup)", async () => {
    const delayedLookupA = deferred<Response>();
    let lookupACalls = 0;
    const confirmedTokens: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/notifications/unsubscribe?token=tokA")) {
        lookupACalls += 1;
        // StrictMode invokes mount effect twice: first call is aborted; second call resolves valid.
        if (lookupACalls === 1) return delayedLookupA.promise;
        return jsonResponse({ valid: true });
      }
      if (url.includes("/api/notifications/unsubscribe?token=tokB")) {
        return jsonResponse({ valid: false, reason: "expired" });
      }
      if (url.endsWith("/api/notifications/unsubscribe") && init?.method === "POST") {
        confirmedTokens.push((JSON.parse(String(init.body)) as { token: string }).token);
        return jsonResponse({ unsubscribed: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <StrictMode>
        <DirtyGuardProvider>
          <RouterProvider>
            <TokenNav />
            <UnsubscribePage />
          </RouterProvider>
        </DirtyGuardProvider>
      </StrictMode>,
    );

    // Valid lookup on initial mount under StrictMode MUST NOT be discarded.
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
      ).toBeTruthy();
    });
    expect(window.location.search).toBe("");

    // Obsolete delayed lookup from first StrictMode invocation cannot overwrite valid state.
    await act(async () => {
      delayedLookupA.resolve(jsonResponse({ valid: false, reason: "invalid" }));
    });
    expect(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i })).toBeTruthy();

    // Explicit confirm submits tokA.
    fireEvent.click(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }));
    await waitFor(() => {
      expect(screen.getByText(/Unsubscribed from reminder emails/i)).toBeTruthy();
    });
    expect(confirmedTokens).toEqual(["tokA"]);

    // Token change A -> B resets confirmed state and reflects expired B.
    fireEvent.click(screen.getByRole("button", { name: "Go Unsub B" }));
    await waitFor(() => {
      expect(screen.getByText(/Unsubscribe link expired/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Unsubscribed from reminder emails/i)).toBeNull();
  });

  it("FIX-S17R3-01: ResetPasswordPage works cleanly under React StrictMode (initial submit, token change, delayed obsolete submit fenced)", async () => {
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
      <StrictMode>
        <DirtyGuardProvider>
          <RouterProvider>
            <Probe />
          </RouterProvider>
        </DirtyGuardProvider>
      </StrictMode>,
    );

    expect(window.location.search).toBe("");
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "VeryStrongPassphrase!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Update password/i }));

    // Navigate away A -> B -> A while first submission is still pending.
    fireEvent.click(screen.getByRole("button", { name: "Go Reset B" }));
    fireEvent.click(screen.getByRole("button", { name: "Go Reset A" }));

    await act(async () => {
      firstReset.resolve(jsonResponse({ status: true }));
    });
    expect(screen.getByTestId("rp-path").textContent).toBe("/reset-password");

    // Fresh submit on reopened A succeeds and navigates cleanly.
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "AnotherStrongPassphrase!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Update password/i }));
    await waitFor(() => {
      expect(screen.getByTestId("rp-path").textContent).toBe("/sign-in");
    });
  });

  it("FIX-S17R3-03: clears expired protected state automatically during an outage without another network request, ignores obsolete timers after renewal/switch, and enforces manual Retry-After cooldown", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const t0 = new Date("2026-12-26T12:00:00.000Z").getTime();
    vi.setSystemTime(t0);

    const aliceShort = makeMe("u-alice", "s-alice-1", new Date(t0 + 20_000).toISOString());
    const aliceRenewed = makeMe("u-alice", "s-alice-1", new Date(t0 + 120_000).toISOString());
    const bobLong = makeMe("u-bob", "s-bob-1", new Date(t0 + 300_000).toISOString());

    let mode: "aliceShort" | "429" | "aliceRenewed" = "aliceShort";
    let meCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/notifications/unread-count")) {
        return jsonResponse({ unreadCount: 0, serverTime: new Date().toISOString() });
      }
      if (url.includes("/api/me")) {
        meCalls += 1;
        if (mode === "aliceShort") return jsonResponse(aliceShort);
        if (mode === "aliceRenewed") return jsonResponse(aliceRenewed);
        return jsonResponse(
          { error: { code: "RATE_LIMITED", message: "Too many requests." } },
          429,
          { "retry-after": "12" },
        );
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const flush = async () => {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <AuthProvider>
            <AuthTimerHarness bobMe={bobLong} />
          </AuthProvider>
        </RouterProvider>
      </DirtyGuardProvider>,
    );
    await flush();

    expect(screen.getByTestId("status").textContent).toBe("authenticated");
    expect(screen.getByTestId("protected-body").textContent).toBe("PROTECTED_u-alice");

    // 1) Transient 429 triggers Retry-After cooldown (12s); manual retry is blocked & AppShell button disabled.
    mode = "429";
    fireEvent.click(screen.getByRole("button", { name: "Revalidate" }));
    await flush();

    const callsAfter429 = meCalls;
    expect(screen.getByTestId("cooldown").textContent).toBe("12");
    const alertEl = screen.getByRole("alert");
    const retryBtn = within(alertEl).getByRole("button", {
      name: /Retry in 12s/i,
    }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(true);

    // Calling refresh({ mode: "revalidate" }) during cooldown MUST NOT hit the network.
    fireEvent.click(screen.getByRole("button", { name: "Revalidate" }));
    await flush();
    expect(meCalls).toBe(callsAfter429);

    // 2) Advance 20s past Alice's session expiry without any network request -> clears automatically!
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    await flush();

    expect(screen.getByTestId("status").textContent).toBe("unauthenticated");
    expect(screen.queryByTestId("protected-body")).toBeNull();
    expect(meCalls).toBe(callsAfter429);

    // 3) Re-establish Alice (short 20s), renew to 120s before 20s, verify obsolete 20s timer does NOT clear Alice!
    const now1 = Date.now();
    const aliceShort2 = makeMe("u-alice", "s-alice-2", new Date(now1 + 20_000).toISOString());
    const aliceRenewed2 = makeMe("u-alice", "s-alice-2", new Date(now1 + 120_000).toISOString());
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/notifications/unread-count")) {
        return jsonResponse({ unreadCount: 0, serverTime: new Date().toISOString() });
      }
      if (url.includes("/api/me")) {
        return jsonResponse(mode === "aliceRenewed" ? aliceRenewed2 : aliceShort2);
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    mode = "aliceShort";
    fireEvent.click(screen.getByRole("button", { name: "Revalidate" }));
    await flush();
    expect(screen.getByTestId("sess").textContent).toBe("s-alice-2");

    mode = "aliceRenewed";
    fireEvent.click(screen.getByRole("button", { name: "Revalidate" }));
    await flush();

    await act(async () => {
      vi.advanceTimersByTime(25_000);
    });
    await flush();
    expect(screen.getByTestId("status").textContent).toBe("authenticated");
    expect(screen.getByTestId("sess").textContent).toBe("s-alice-2");

    // 4) Switch to Bob (300s) before Alice's renewed 120s expires; advancing 120s MUST NOT clear Bob!
    fireEvent.click(screen.getByRole("button", { name: "Switch Bob" }));
    await flush();
    expect(screen.getByTestId("user").textContent).toBe("u-bob");

    await act(async () => {
      vi.advanceTimersByTime(130_000);
    });
    await flush();
    expect(screen.getByTestId("status").textContent).toBe("authenticated");
    expect(screen.getByTestId("user").textContent).toBe("u-bob");
  });
});
