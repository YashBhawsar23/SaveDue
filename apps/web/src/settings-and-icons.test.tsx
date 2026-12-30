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
        expiresAt: "2027-01-20T10:00:00.000Z",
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
              expiresAt: "2027-01-20T10:00:00.000Z",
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
            expiresAt: "2027-01-20T10:00:00.000Z",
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
});
