import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProtectedWorkspace } from "./App.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { RouteBoundary, RouteLoadingFallback } from "./components/RouteBoundary.js";
import { clearChunkReloadGuard, isDynamicImportError } from "./components/route-boundary-utils.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { useToast } from "./components/ui/toast-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { RouterProvider } from "./router.js";

vi.mock("./components/layout/ProtectedShell.js", () => {
  throw new TypeError("Failed to fetch dynamically imported module: ProtectedShell.js");
});

function ToastHarness() {
  const { push, clearAll } = useToast();
  return (
    <div>
      <button type="button" onClick={() => push("First notice", "success")}>
        Push first
      </button>
      <button type="button" onClick={() => push("Second notice", "info")}>
        Push second
      </button>
      <button
        type="button"
        onClick={() => {
          push("Burst 1", "info");
          push("Burst 2", "info");
          push("Burst 3", "info");
          push("Burst 4", "info");
        }}
      >
        Push burst
      </button>
      <button type="button" onClick={clearAll}>
        Clear all
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearChunkReloadGuard();
});

describe("Stage 18 & 18-R — RouteBoundary, stale chunk recovery & StrictMode-safe Toast timers", () => {
  it("recognizes standard dynamic-import / chunk load failure messages only", () => {
    expect(
      isDynamicImportError(new TypeError("Failed to fetch dynamically imported module: /x.js")),
    ).toBe(true);
    const chunkErr = new Error("Loading chunk 4 failed.");
    chunkErr.name = "ChunkLoadError";
    expect(isDynamicImportError(chunkErr)).toBe(true);
    expect(isDynamicImportError(new Error("Normal render crash"))).toBe(false);
    expect(isDynamicImportError("string error")).toBe(false);
  });

  it("FIX-S18R-05: keeps loading live region outside any aria-busy='true' subtree", () => {
    render(<RouteLoadingFallback label="Loading library..." />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).not.toHaveAttribute("aria-busy");
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(status).toHaveTextContent("Loading library...");
  });

  it("renders safe chunk recovery UI without infinite reload when guard is already set", () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    window.sessionStorage.setItem("savedue:chunk-reload-attempted", "1");

    const ThrowChunk = () => {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/stale.js");
    };

    render(
      <RouteBoundary resetKey="/app">
        <ThrowChunk />
      </RouteBoundary>,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Page update available");
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
    consoleErr.mockRestore();
  });

  it("FIX-S18R-02: actual ProtectedWorkspace catches rejected shell and route preloads without unhandledrejection", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    window.sessionStorage.setItem("savedue:chunk-reload-attempted", "1");
    const unhandled: unknown[] = [];
    const onUnhandled = (event: PromiseRejectionEvent) => {
      event.preventDefault();
      unhandled.push(event.reason);
    };
    window.addEventListener("unhandledrejection", onUnhandled);
    try {
      const preload = vi.fn(() => Promise.reject(new TypeError("Failed to fetch route chunk")));
      const authValue: AuthContextValue = {
        status: "authenticated",
        account: {
          user: {
            id: "u1",
            name: "Reader",
            email: "reader@example.invalid",
            emailVerified: true,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          session: {
            id: "s1",
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            createdAt: "2026-01-01T00:00:00.000Z",
            ipAddress: null,
            userAgent: null,
          },
          isOwner: false,
        },
        error: null,
        sessionGeneration: 1,
        isCurrentSession: () => true,
        signOutWarning: null,
        clearSignOutWarning: () => {},
        retryCooldownSeconds: 0,
        refresh: async () => null,
        clearAccount: () => {},
        setAccount: () => {},
        signOut: async () => ({ outcome: "confirmed" }),
        handleContextMismatch: () => {},
      };

      window.history.replaceState(null, "", "/app/dashboard");
      render(
        <DirtyGuardProvider>
          <RouterProvider>
            <AuthContext.Provider value={authValue}>
              <ProtectedWorkspace preload={preload}>
                <p>Protected content</p>
              </ProtectedWorkspace>
            </AuthContext.Provider>
          </RouterProvider>
        </DirtyGuardProvider>,
      );

      const alert = await screen.findByRole("alert");
      expect(alert).toBeInTheDocument();
      expect(preload).toHaveBeenCalledTimes(1);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(unhandled).toHaveLength(0);
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled);
      consoleErr.mockRestore();
    }
  });

  it("FIX-S18R-05: handles rapid same-tick burst, eviction, manual dismiss, clearAll, and independent expiration under StrictMode", () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <StrictMode>
        <ToastProvider>
          <ToastHarness />
        </ToastProvider>
      </StrictMode>,
    );

    // 1. Independent expiration
    fireEvent.click(screen.getByRole("button", { name: "Push first" }));
    expect(screen.getByText("First notice")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Push second" }));
    expect(screen.getByText("First notice")).toBeInTheDocument();
    expect(screen.getByText("Second notice")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2_100);
    });
    expect(screen.queryByText("First notice")).not.toBeInTheDocument();
    expect(screen.getByText("Second notice")).toBeInTheDocument();

    // 2. Rapid burst in same tick: monotonic IDs, max 3 visible, evicted oldest cleanly
    fireEvent.click(screen.getByRole("button", { name: "Push burst" }));
    expect(screen.queryByText("Burst 1")).not.toBeInTheDocument();
    expect(screen.getByText("Burst 2")).toBeInTheDocument();
    expect(screen.getByText("Burst 3")).toBeInTheDocument();
    expect(screen.getByText("Burst 4")).toBeInTheDocument();

    // 3. Manual dismiss
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss notification" })[0]!);
    expect(screen.queryByText("Burst 2")).not.toBeInTheDocument();
    expect(screen.getByText("Burst 3")).toBeInTheDocument();

    // 4. Session cleanup via clearAll
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(screen.queryByText("Burst 3")).not.toBeInTheDocument();
    expect(screen.queryByText("Burst 4")).not.toBeInTheDocument();

    // 5. Unmount clears pending timers without error
    fireEvent.click(screen.getByRole("button", { name: "Push first" }));
    unmount();
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
  });
});
