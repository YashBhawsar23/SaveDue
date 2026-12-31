import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { AppShell } from "./components/layout/AppShell.js";
import { FounderStorySection } from "./components/home/FounderStorySection.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { describeSessionDevice } from "./lib/account-utils.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";
import { AccountSettingsPage } from "./pages/AccountPages.js";
import { RouterProvider } from "./router.js";

function makeAuthValue(overrides?: Partial<AuthContextValue>): AuthContextValue {
  return {
    status: "authenticated",
    account: {
      user: {
        id: "u-settings-1",
        name: "Yash Bhawsar",
        email: "yash@example.com",
        emailVerified: true,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      preferences: {
        timezone: "Asia/Kolkata",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      session: {
        id: "sess-12345678",
        createdAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:00.000Z",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      },
      isOwner: false,
    },
    error: null,
    sessionGeneration: 1,
    isCurrentSession: () => true,
    signOutWarning: null,
    clearSignOutWarning: vi.fn(),
    retryCooldownSeconds: 0,
    refresh: vi.fn().mockResolvedValue(null),
    clearAccount: vi.fn(),
    setAccount: vi.fn(),
    signOut: vi.fn().mockResolvedValue({ outcome: "confirmed" }),
    handleContextMismatch: vi.fn(),
    ...overrides,
  };
}

function makeJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("Account Settings consolidation & Creator social media icons", () => {
  it("parses readable browser and operating system labels without inventing locations", () => {
    expect(
      describeSessionDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      ),
    ).toBe("Chrome on Windows");
    expect(
      describeSessionDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      ),
    ).toBe("Edge on Windows");
    expect(
      describeSessionDevice(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iPhone");
    expect(
      describeSessionDevice(
        "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      ),
    ).toBe("Firefox on Linux");
    expect(describeSessionDevice(null)).toBe("Browser or client device");
    expect(describeSessionDevice("CustomBot/1.0")).toBe("Browser or client device");
  });

  it("replaces Account/Profile/Password/Sessions with a single Account Settings nav item and keeps Owner separate", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      makeJsonResponse({ unreadCount: 0, serverTime: "2026-12-30T00:00:00.000Z" }),
    );
    window.history.replaceState(null, "", "/settings");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <DirtyGuardProvider>
          <RouterProvider>
            <AuthContext.Provider value={makeAuthValue()}>
              <AppShell>
                <p>Settings body</p>
              </AppShell>
            </AuthContext.Provider>
          </RouterProvider>
        </DirtyGuardProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("link", { name: "Account Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("link", { name: /^Account$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Profile$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Password$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Sessions$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Owner$/i })).not.toBeInTheDocument();
  });

  it("renders consolidated sections in order, preserves password input across collapse, and lazy-loads sessions", async () => {
    let sessionsFetchCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/sessions")) {
        sessionsFetchCount += 1;
        return makeJsonResponse({
          sessions: [
            {
              id: "sess-12345678",
              createdAt: "2026-12-20T10:00:00.000Z",
              updatedAt: "2026-12-20T10:00:00.000Z",
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
              userAgent:
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
              isCurrent: true,
            },
          ],
        });
      }
      if (url.includes("/api/notifications/preferences")) {
        return makeJsonResponse({
          inAppRemindersEnabled: true,
          emailRemindersEnabled: false,
          emailVerified: true,
          reminderEmailConfigured: true,
        });
      }
      if (url.includes("/api/ai/preferences")) {
        return makeJsonResponse({
          aiEnrichmentEnabled: false,
          serverAiAvailable: true,
        });
      }
      return makeJsonResponse({});
    });

    window.history.replaceState(null, "", "/settings");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <DirtyGuardProvider>
          <RouterProvider>
            <ToastProvider>
              <AuthContext.Provider value={makeAuthValue()}>
                <AccountSettingsPage />
              </AuthContext.Provider>
            </ToastProvider>
          </RouterProvider>
        </DirtyGuardProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
    expect(screen.queryByText(/Timezone \(IANA\)/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Back to account/i })).not.toBeInTheDocument();

    // Verify exact required section order in the DOM.
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent?.trim());
    expect(headings).toEqual([
      "Profile",
      "Security",
      "Reminder notifications",
      "AI assistance",
      "Install SaveDue",
      "Browser extension",
      "Delete account",
    ]);

    // Timezone selector keeps IANA value internally while displaying readable text.
    const tzSelect = screen.getByLabelText("Timezone") as HTMLSelectElement;
    expect(tzSelect.value).toBe("Asia/Kolkata");
    expect(tzSelect.selectedOptions[0]?.textContent).toContain("Asia / Kolkata");

    // Password form starts collapsed, preserves input across collapse/re-expand.
    const togglePw = screen.getByRole("button", { name: "Change password" });
    expect(togglePw).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(togglePw);
    expect(togglePw).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "keep-me-12345" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Hide form" }));
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByLabelText("Current password")).toHaveValue("keep-me-12345");

    // Active sessions stay lazy until expanded and display readable device info.
    expect(sessionsFetchCount).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Chrome on Windows")).toBeVisible();
    expect(screen.getByText("Current device")).toBeVisible();
    expect(screen.queryByText(/Mozilla\/5\.0/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sess-12345678/i)).not.toBeInTheDocument();
    expect(sessionsFetchCount).toBe(1);
  });

  it("redirects legacy /settings/password route to /settings#password and expands password form", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/me")) {
        return makeJsonResponse({
          user: {
            id: "u-settings-1",
            name: "Yash Bhawsar",
            email: "yash@example.com",
            emailVerified: true,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
          preferences: { timezone: "UTC", updatedAt: "2026-12-01T00:00:00.000Z" },
          session: {
            id: "sess-12345678",
            createdAt: "2026-12-20T10:00:00.000Z",
            updatedAt: "2026-12-20T10:00:00.000Z",
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          },
        });
      }
      if (url.includes("/unread-count")) {
        return makeJsonResponse({ unreadCount: 0, serverTime: "2026-12-30T00:00:00.000Z" });
      }
      if (url.includes("/api/notifications/preferences")) {
        return makeJsonResponse({
          inAppRemindersEnabled: true,
          emailRemindersEnabled: false,
          emailVerified: true,
          reminderEmailConfigured: true,
        });
      }
      if (url.includes("/api/ai/preferences")) {
        return makeJsonResponse({ aiEnrichmentEnabled: false, serverAiAvailable: true });
      }
      return makeJsonResponse({});
    });

    window.history.replaceState(null, "", "/settings/password");
    render(<App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.hash).toBe("#password");
    });
    expect(document.title).toMatch(/Account Settings/);
    expect(await screen.findByLabelText("Current password")).toBeVisible();
  });

  it("renders refined Creator social media icons with exact URLs, accessible names, and local single-colour SVGs", () => {
    render(<FounderStorySection />);

    const instagram = screen.getByRole("link", { name: "Connect with Yash Bhawsar on Instagram" });
    const linkedin = screen.getByRole("link", { name: "Connect with Yash Bhawsar on LinkedIn" });
    const whatsapp = screen.getByRole("link", { name: "Message Yash Bhawsar on WhatsApp" });

    expect(instagram).toHaveAttribute("href", "https://www.instagram.com/_yashbhawsar/");
    expect(linkedin).toHaveAttribute("href", "https://www.linkedin.com/in/yash-bhawsar97/");
    expect(whatsapp).toHaveAttribute(
      "href",
      "https://wa.me/918319557392?text=Hi%20Yash%2C%20I%20came%20across%20SaveDue%20and%20would%20like%20to%20connect%20with%20you.",
    );

    for (const link of [instagram, linkedin, whatsapp]) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
      expect(link).toHaveClass("sd-social-link");
      const svg = link.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg).toHaveAttribute("viewBox", "0 0 24 24");
      expect(svg).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("refreshes active sessions on reopen, retries failures, refreshes after password change, fences delayed responses, supports revocations/current sign-out, and preserves edits across disclosures", async () => {
    const currentSession = {
      id: "sess-current",
      createdAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:00:00.000Z",
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      isCurrent: true,
    };
    const laptopSession = {
      id: "sess-laptop",
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
      expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      isCurrent: false,
    };
    const phoneSession = {
      id: "sess-phone",
      createdAt: "2026-12-22T10:00:00.000Z",
      updatedAt: "2026-12-22T10:00:00.000Z",
      expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      isCurrent: false,
    };

    let sessionsCallCount = 0;
    let resolveDelayedStale: ((res: Response) => void) | null = null;
    let resolveDelayedRevokeStale: ((res: Response) => void) | null = null;
    let sessionsMode:
      | "initial"
      | "reopen_with_new"
      | "fail_once"
      | "delayed_stale"
      | "delayed_revoke_stale"
      | "after_password_change"
      | "multi_before_revoke"
      | "after_revoke"
      | "only_current" = "initial";

    const clearAccountMock = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/notifications/preferences")) {
        return makeJsonResponse({
          inAppRemindersEnabled: true,
          emailRemindersEnabled: false,
          emailVerified: true,
          reminderEmailConfigured: true,
        });
      }
      if (url.includes("/api/ai/preferences")) {
        return makeJsonResponse({ aiEnrichmentEnabled: false, serverAiAvailable: true });
      }
      if (url.endsWith("/api/sessions") && method === "GET") {
        sessionsCallCount += 1;
        if (sessionsMode === "initial") {
          return makeJsonResponse({ sessions: [currentSession] });
        }
        if (sessionsMode === "reopen_with_new") {
          return makeJsonResponse({ sessions: [currentSession, laptopSession] });
        }
        if (sessionsMode === "fail_once") {
          sessionsMode = "reopen_with_new";
          return makeJsonResponse({ message: "Temporary session outage." }, 503);
        }
        if (sessionsMode === "delayed_stale") {
          sessionsMode = "after_password_change";
          return new Promise<Response>((resolve) => {
            resolveDelayedStale = resolve;
          });
        }
        if (sessionsMode === "delayed_revoke_stale") {
          sessionsMode = "after_revoke";
          return new Promise<Response>((resolve) => {
            resolveDelayedRevokeStale = resolve;
          });
        }
        if (sessionsMode === "after_password_change" || sessionsMode === "only_current") {
          return makeJsonResponse({ sessions: [currentSession] });
        }
        if (sessionsMode === "multi_before_revoke") {
          return makeJsonResponse({ sessions: [currentSession, laptopSession, phoneSession] });
        }
        if (sessionsMode === "after_revoke") {
          return makeJsonResponse({ sessions: [currentSession, phoneSession] });
        }
      }
      if (url.endsWith("/api/account/password") && method === "POST") {
        return makeJsonResponse({ status: "ok" });
      }
      if (url.endsWith("/api/sessions/sess-laptop") && method === "DELETE") {
        sessionsMode = "after_revoke";
        return makeJsonResponse({ status: "ok" });
      }
      if (url.endsWith("/api/sessions/revoke-others") && method === "POST") {
        sessionsMode = "only_current";
        return makeJsonResponse({ status: "ok", revokedCount: 1 });
      }
      if (url.endsWith("/api/sessions/sess-current") && method === "DELETE") {
        return makeJsonResponse({ status: "ok" });
      }
      return makeJsonResponse({});
    });

    window.history.replaceState(null, "", "/settings");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DirtyGuardProvider>
          <RouterProvider>
            <ToastProvider>
              <AuthContext.Provider value={makeAuthValue({ clearAccount: clearAccountMock })}>
                <AccountSettingsPage />
              </AuthContext.Provider>
            </ToastProvider>
          </RouterProvider>
        </DirtyGuardProvider>
      </QueryClientProvider>,
    );

    // 1. Zero session requests before first expansion.
    expect(sessionsCallCount).toBe(0);

    // Preserve profile edits & password values across disclosure toggles.
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Yash Draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "CurrentPass123" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "UniqueNewPass_98765" },
    });

    // First expand loads initial current session.
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Chrome on Windows")).toBeVisible();
    expect(sessionsCallCount).toBe(1);

    // 2. Collapse & reopen fetches newly created session (Firefox on Linux).
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "reopen_with_new";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Firefox on Linux")).toBeVisible();
    expect(sessionsCallCount).toBe(2);

    // 3. Failure displays Retry button and retry succeeds cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "fail_once";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Temporary session outage.")).toBeVisible();
    expect(screen.queryByText("No active sessions found.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Firefox on Linux")).toBeVisible();

    // 4 & 5. Delayed stale session fetch cannot restore revoked sessions after password change.
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "delayed_stale";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Loading active sessions...")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    expect(
      await screen.findByText(
        "Password changed successfully. All other active sessions have been signed out.",
      ),
    ).toBeVisible();
    expect(await screen.findByText("Chrome on Windows")).toBeVisible();
    expect(screen.queryByText("Firefox on Linux")).not.toBeInTheDocument();

    // Now resolve the delayed pre-change response containing Firefox on Linux — MUST be ignored!
    resolveDelayedStale?.(makeJsonResponse({ sessions: [currentSession, laptopSession] }));
    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByText("Firefox on Linux")).not.toBeInTheDocument();

    // Profile draft remained untouched throughout disclosure toggles & password change.
    expect(screen.getByLabelText("Display name")).toHaveValue("Yash Draft");

    // 6. Individual revoke, bulk revoke-others, and current-session sign-out all work cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "multi_before_revoke";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Firefox on Linux")).toBeVisible();
    expect(screen.getByText("Safari on iPhone")).toBeVisible();

    // Individual revoke removes Firefox on Linux and fences a delayed stale list response.
    fireEvent.click(screen.getAllByRole("button", { name: "Revoke" })[0]!);
    expect(await screen.findByText("Session revoked.")).toBeVisible();
    expect(screen.queryByText("Firefox on Linux")).not.toBeInTheDocument();
    expect(screen.getByText("Safari on iPhone")).toBeVisible();

    // Also verify a delayed response started before another revocation cannot restore it.
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "delayed_revoke_stale";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Loading active sessions...")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "only_current";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Chrome on Windows")).toBeVisible();
    resolveDelayedRevokeStale?.(
      makeJsonResponse({ sessions: [currentSession, laptopSession, phoneSession] }),
    );
    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByText("Firefox on Linux")).not.toBeInTheDocument();
    expect(screen.queryByText("Safari on iPhone")).not.toBeInTheDocument();

    // Reopen multi list to verify bulk revoke-others and current-session sign-out.
    fireEvent.click(screen.getByRole("button", { name: "Hide sessions" }));
    sessionsMode = "multi_before_revoke";
    fireEvent.click(screen.getByRole("button", { name: "Manage sessions" }));
    expect(await screen.findByText("Safari on iPhone")).toBeVisible();

    // Bulk revoke-others removes Safari on iPhone and refreshes cleanly.
    fireEvent.click(screen.getByRole("button", { name: "Sign out other sessions" }));
    expect(await screen.findByText("Signed out 1 other session(s).")).toBeVisible();
    expect(screen.queryByText("Safari on iPhone")).not.toBeInTheDocument();

    // Current-session sign-out invokes clearAccount with session-revoked broadcast.
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => {
      expect(clearAccountMock).toHaveBeenCalledWith({ broadcast: "session-revoked" });
    });
  });
});
