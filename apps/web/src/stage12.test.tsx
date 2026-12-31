import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { NotificationPreferencesCard } from "./components/account/NotificationPreferencesCard.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { notificationsApi, type NotificationItemDto } from "./lib/notifications-api.js";
import { NotificationsPage } from "./pages/NotificationsPage.js";
import { UnsubscribePage } from "./pages/UnsubscribePage.js";
import { RouterContext, type RouterContextValue } from "./router-hooks.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeAuth(): AuthContextValue {
  return {
    status: "authenticated",
    sessionGeneration: 1,
    isCurrentSession: (g) => g === 1,
    account: {
      user: {
        id: "user-s12-1",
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
    error: null,
    signOutWarning: null,
    clearSignOutWarning: () => undefined,
    retryCooldownSeconds: 0,
    refresh: async () => null,
    clearAccount: () => undefined,
    setAccount: () => undefined,
    signOut: async () => ({ outcome: "confirmed" }),
    handleContextMismatch: () => undefined,
  };
}

function wrap(node: React.ReactNode, search = "") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router: RouterContextValue = {
    location: { pathname: "/app/notifications", search, historyScope: null },
    navigate: () => undefined,
    setActiveSearchScope: () => undefined,
  };
  return render(
    <QueryClientProvider client={qc}>
      <RouterContext.Provider value={router}>
        <ToastProvider>
          <AuthContext.Provider value={makeAuth()}>{node}</AuthContext.Provider>
        </ToastProvider>
      </RouterContext.Provider>
    </QueryClientProvider>,
  );
}

const SAMPLE_NOTIF: NotificationItemDto = {
  id: "11111111-1111-4111-8111-111111111111",
  resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  reminderId: "22222222-2222-4222-8222-222222222222",
  kind: "reminder_due",
  title: "<script>alert(1)</script> Read Spec",
  dueAt: "2026-12-25T10:00:00.000Z",
  scheduledTimezone: "UTC",
  reminderVersion: 1,
  resourceStatus: "archived",
  readAt: null,
  createdAt: "2026-12-25T10:00:05.000Z",
};

describe("Stage 12 notification centre, preferences & unsubscribe UI", () => {
  it("renders notifications safely as plain text, marks single read, and sends cutoffAt on mark-all-read", async () => {
    const serverTime = "2026-12-26T00:00:00.000Z";
    vi.spyOn(notificationsApi, "list").mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [SAMPLE_NOTIF], nextCursor: null, unreadCount: 1, serverTime },
    });
    const markReadSpy = vi.spyOn(notificationsApi, "markRead").mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        notification: { ...SAMPLE_NOTIF, readAt: serverTime },
        unreadCount: 0,
      },
    });
    const markAllSpy = vi.spyOn(notificationsApi, "markAllRead").mockResolvedValue({
      ok: true,
      status: 200,
      data: { updatedCount: 1, unreadCount: 0, cutoffAt: serverTime },
    });

    wrap(<NotificationsPage />);
    expect(await screen.findByText("<script>alert(1)</script> Read Spec")).toBeTruthy();
    expect(screen.getByText("Archived link")).toBeTruthy();
    expect(document.querySelectorAll("script").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await waitFor(() => {
      expect(markAllSpy).toHaveBeenCalledWith(serverTime);
    });

    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => {
      expect(markReadSpy).toHaveBeenCalledWith(SAMPLE_NOTIF.id);
    });
  });

  it("shows opt-in email toggle and disabled provider notice honestly in NotificationPreferencesCard", async () => {
    vi.spyOn(notificationsApi, "getPreferences").mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        inAppRemindersEnabled: true,
        emailRemindersEnabled: false,
        emailVerified: true,
        reminderEmailConfigured: false,
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
    });
    const updateSpy = vi.spyOn(notificationsApi, "updatePreferences").mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        inAppRemindersEnabled: true,
        emailRemindersEnabled: true,
        emailVerified: true,
        reminderEmailConfigured: false,
        updatedAt: "2026-12-26T00:00:01.000Z",
      },
    });

    wrap(<NotificationPreferencesCard />);
    expect(await screen.findByText("Email delivery disabled")).toBeTruthy();
    const emailBox = screen.getByLabelText(/Optional reminder emails/i) as HTMLInputElement;
    expect(emailBox.checked).toBe(false);

    fireEvent.click(emailBox);
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ emailRemindersEnabled: true });
    });
  });

  it("never mutates preferences on GET in UnsubscribePage and requires explicit confirmation click", async () => {
    const token = "A".repeat(43);
    const lookupSpy = vi
      .spyOn(notificationsApi, "lookupUnsubscribe")
      .mockResolvedValue({ ok: true, status: 200, data: { valid: true } });
    const confirmSpy = vi
      .spyOn(notificationsApi, "confirmUnsubscribe")
      .mockResolvedValue({ ok: true, status: 200, data: { unsubscribed: true } });

    wrap(<UnsubscribePage />, `?token=${token}`);
    expect(
      await screen.findByRole("button", { name: "Unsubscribe from reminder emails" }),
    ).toBeTruthy();
    expect(lookupSpy).toHaveBeenCalledWith(token, expect.any(AbortSignal));
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe from reminder emails" }));
    expect(await screen.findByText("Unsubscribed from reminder emails")).toBeTruthy();
    expect(confirmSpy).toHaveBeenCalledWith(token);
  });
});
