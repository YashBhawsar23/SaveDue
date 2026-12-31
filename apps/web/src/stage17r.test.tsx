import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "./auth-context.js";
import { useAuth } from "./auth-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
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

function TestNavControls() {
  const { navigate } = useRouter();
  return (
    <div>
      <button type="button" onClick={() => navigate("/unsubscribe?token=tokB")}>
        Go B
      </button>
      <button type="button" onClick={() => navigate("/unsubscribe")}>
        Go Empty
      </button>
      <button type="button" onClick={() => navigate("/reset-password?token=rstB")}>
        Go Reset B
      </button>
      <button type="button" onClick={() => navigate("/reset-password")}>
        Go Reset Empty
      </button>
    </div>
  );
}

function AuthProbe() {
  const auth = useAuth();
  return (
    <div>
      <div data-testid="auth-status">{auth.status}</div>
      <div data-testid="auth-user">{auth.account?.user.id ?? "none"}</div>
      <div data-testid="auth-gen">{auth.sessionGeneration}</div>
      <div data-testid="auth-error">{auth.error ?? ""}</div>
      <button type="button" onClick={() => void auth.refresh()}>
        Refresh
      </button>
      <button
        type="button"
        onClick={() => auth.setAccount(ME_BOB, { newGeneration: true, broadcast: false })}
      >
        Switch Bob
      </button>
    </div>
  );
}

describe("Stage 17-R — UnsubscribePage, ResetPasswordPage & AuthProvider regressions", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.history.replaceState(null, "", "/unsubscribe?token=tokA");
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("FIX-S17R-05: UnsubscribePage handles A -> B navigation, aborts obsolete lookup, ignores delayed A, binds confirm to B, and preserves history state", async () => {
    const lookupA = deferred<Response>();
    let abortedA = false;
    const confirmedTokens: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/notifications/unsubscribe?token=tokA")) {
        init?.signal?.addEventListener("abort", () => {
          abortedA = true;
        });
        return lookupA.promise;
      }
      if (url.includes("/api/notifications/unsubscribe?token=tokB")) {
        return jsonResponse({ valid: true });
      }
      if (url.endsWith("/api/notifications/unsubscribe") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { token: string };
        confirmedTokens.push(body.token);
        return jsonResponse({ unsubscribed: true });
      }
      return jsonResponse({ error: { code: "NOT_FOUND", message: "unexpected" } }, 404);
    }) as typeof fetch;

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <TestNavControls />
          <UnsubscribePage />
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect(window.location.search).toBe("");
    const initialIdx = (window.history.state as { __srIdx?: number } | null)?.__srIdx;
    expect(typeof initialIdx).toBe("number");
    expect(screen.getByText(/Checking unsubscribe link/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Go B" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
      ).toBeTruthy();
    });
    expect(abortedA).toBe(true);
    expect(window.location.search).toBe("");
    expect((window.history.state as { __srIdx?: number } | null)?.__srIdx).toBe(initialIdx! + 1);

    // Delayed response for A arriving after B must be ignored.
    await act(async () => {
      lookupA.resolve(jsonResponse({ valid: false, reason: "expired" }));
    });
    expect(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Unsubscribe from reminder emails/i }));
    await waitFor(() => {
      expect(screen.getByText(/Unsubscribed from reminder emails/i)).toBeTruthy();
    });
    expect(confirmedTokens).toEqual(["tokB"]);

    // Navigating to tokenless /unsubscribe resets confirmed state and fails closed.
    fireEvent.click(screen.getByRole("button", { name: "Go Empty" }));
    await waitFor(() => {
      expect(screen.getByText(/Invalid unsubscribe link/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Unsubscribed from reminder emails/i)).toBeNull();
  });

  it("FIX-S17R-05: ResetPasswordPage resets token on A -> B and tokenless navigation without reload", async () => {
    window.history.replaceState(null, "", "/reset-password?token=rstA");
    const submittedTokens: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/reset-password") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { token: string };
        submittedTokens.push(body.token);
        return jsonResponse({ status: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    render(
      <DirtyGuardProvider>
        <RouterProvider>
          <TestNavControls />
          <ResetPasswordPage />
        </RouterProvider>
      </DirtyGuardProvider>,
    );

    expect(window.location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Go Reset B" }));
    expect(window.location.search).toBe("");

    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "VeryStrongPassphrase!2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Update password/i }));
    await waitFor(() => {
      expect(submittedTokens).toEqual(["rstB"]);
    });

    // Navigating to missing token disables submit.
    fireEvent.click(screen.getByRole("button", { name: "Go Reset Empty" }));
    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: /Update password/i }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });
  });

  it("FIX-S17R-06: AuthProvider stays fail-closed on initial 429, keeps active session on transient 429/503/network with Retry-After cooldown, clears on 401/403, and ignores stale prior-gen errors", async () => {
    // 1) Initial unverified session on 429 stays unauthenticated (fail-closed).
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "RATE_LIMITED", message: "Too many requests." } }, 429, {
        "retry-after": "15",
      }),
    ) as typeof fetch;

    const first = render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("auth-status").textContent).toBe("unauthenticated");
    });
    expect(screen.getByTestId("auth-error").textContent).toContain("15 seconds");
    first.unmount();

    // 2) Active verified session survives 429, 503, and network error, respects cooldown,
    //    recovers on 200, and clears on genuine 401.
    let mode: "ok" | "429" | "503" | "net" | "401" | "delayed401" = "ok";
    let fetchCount = 0;
    const delayed = deferred<Response>();

    globalThis.fetch = vi.fn(async () => {
      fetchCount += 1;
      if (mode === "ok") return jsonResponse(ME_ALICE);
      if (mode === "429")
        return jsonResponse(
          { error: { code: "RATE_LIMITED", message: "Too many requests." } },
          429,
          { "retry-after": "30" },
        );
      if (mode === "503")
        return jsonResponse({ error: { code: "SERVICE_UNAVAILABLE", message: "Down." } }, 503);
      if (mode === "net") throw new TypeError("Failed to fetch");
      if (mode === "delayed401") return delayed.promise;
      return jsonResponse({ error: { code: "UNAUTHORIZED", message: "Expired." } }, 401);
    }) as typeof fetch;

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("auth-status").textContent).toBe("authenticated");
      expect(screen.getByTestId("auth-user").textContent).toBe("u-alice");
    });

    // Transient 503 keeps authenticated state.
    mode = "503";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-error").textContent).toContain("temporarily unavailable");
    });
    expect(screen.getByTestId("auth-status").textContent).toBe("authenticated");

    // Network error keeps authenticated state.
    mode = "net";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-error").textContent).toContain("Unable to reach");
    });
    expect(screen.getByTestId("auth-status").textContent).toBe("authenticated");

    // Subsequent valid 200 clears warning.
    mode = "ok";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-error").textContent).toBe("");
    });

    // Transient 429 keeps authenticated state and applies Retry-After cooldown
    // against BOTH focus events and manual background retries.
    mode = "429";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-error").textContent).toContain("30s");
    });
    expect(screen.getByTestId("auth-status").textContent).toBe("authenticated");
    expect(screen.getByTestId("auth-user").textContent).toBe("u-alice");

    const countAfter429 = fetchCount;
    window.dispatchEvent(new Event("focus"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(fetchCount).toBe(countAfter429);

    // Delayed prior-generation 401 after switching to Bob (which clears cooldown) must NOT clear Bob's session.
    fireEvent.click(screen.getByRole("button", { name: "Switch Bob" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-user").textContent).toBe("u-bob");
    });
    mode = "delayed401";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch Bob" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-user").textContent).toBe("u-bob");
    });
    await act(async () => {
      delayed.resolve(jsonResponse({ error: { code: "UNAUTHORIZED", message: "Old" } }, 401));
    });
    expect(screen.getByTestId("auth-status").textContent).toBe("authenticated");
    expect(screen.getByTestId("auth-user").textContent).toBe("u-bob");

    // Genuine current-generation 401 clears session immediately.
    mode = "401";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => {
      expect(screen.getByTestId("auth-status").textContent).toBe("unauthenticated");
      expect(screen.getByTestId("auth-user").textContent).toBe("none");
    });
  });

  it("FIX-S17R-06: AuthProvider clears state on cross-tab BroadcastChannel signed-in signal", async () => {
    const channels: MockBroadcastChannel[] = [];
    class MockBroadcastChannel {
      name: string;
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        channels.push(this);
      }
      postMessage() {}
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);

    let call = 0;
    globalThis.fetch = vi.fn(async () => {
      call += 1;
      return jsonResponse(call === 1 ? ME_ALICE : ME_BOB);
    }) as typeof fetch;

    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("auth-user").textContent).toBe("u-alice");
    });
    const prevGen = Number(screen.getByTestId("auth-gen").textContent);

    await act(async () => {
      channels[0]?.onmessage?.({
        data: { type: "signed-in", at: Date.now() },
      } as MessageEvent<unknown>);
    });

    await waitFor(() => {
      expect(screen.getByTestId("auth-user").textContent).toBe("u-bob");
    });
    expect(Number(screen.getByTestId("auth-gen").textContent)).toBeGreaterThan(prevGen);
  });
});
