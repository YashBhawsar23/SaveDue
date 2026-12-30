import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DashboardResponseDto } from "./lib/dashboard-api.js";
import { invalidateDashboard } from "./lib/dashboard-invalidation.js";
import { queryKeys } from "./lib/query-keys.js";

const mockDashboardGet = vi.fn();
const mockResourceCreate = vi.fn();
const mockResourceUpdate = vi.fn();
const mockReminderComplete = vi.fn();
const mockNotificationMarkRead = vi.fn();
const mockToastPush = vi.fn();
const mockUpdateProfile = vi.fn();
const mockSetAccount = vi.fn();
const mockClearAccount = vi.fn();
const mockNavigate = vi.fn();
let mockIsCurrentSessionImpl: (gen: number) => boolean = () => true;

vi.mock("./auth-hooks.js", () => ({
  useAuth: () => ({
    account: {
      user: {
        id: "user-alice",
        name: "Alice",
        email: "alice@example.invalid",
        emailVerified: true,
      },
      preferences: { timezone: "UTC", updatedAt: "2027-01-01T00:00:00.000Z" },
      session: { id: "sess-1" },
    },
    status: "authenticated",
    isCurrentSession: (gen: number) => mockIsCurrentSessionImpl(gen),
    setAccount: (...args: unknown[]) => mockSetAccount(...args),
    clearAccount: (...args: unknown[]) => mockClearAccount(...args),
    handleContextMismatch: vi.fn(),
    sessionGeneration: 1,
  }),
}));

vi.mock("./api.js", async () => {
  const actual = await vi.importActual<typeof import("./api.js")>("./api.js");
  return {
    ...actual,
    authApi: {
      ...actual.authApi,
      updateProfile: (...args: unknown[]) => mockUpdateProfile(...args),
    },
  };
});

vi.mock("./router-hooks.js", () => ({
  useRouter: () => ({
    location: { pathname: "/app/dashboard", search: "", hash: "" },
    navigate: (...args: unknown[]) => mockNavigate(...args),
  }),
}));

vi.mock("./components/ui/toast-hooks.js", () => ({
  useToast: () => ({ push: mockToastPush, clearAll: vi.fn() }),
}));

vi.mock("./lib/dashboard-api.js", async () => {
  const actual =
    await vi.importActual<typeof import("./lib/dashboard-api.js")>("./lib/dashboard-api.js");
  return {
    ...actual,
    dashboardApi: { get: (...args: unknown[]) => mockDashboardGet(...args) },
  };
});

vi.mock("./lib/resources-api.js", async () => {
  const actual =
    await vi.importActual<typeof import("./lib/resources-api.js")>("./lib/resources-api.js");
  return {
    ...actual,
    resourcesApi: {
      ...actual.resourcesApi,
      create: (...args: unknown[]) => mockResourceCreate(...args),
      update: (...args: unknown[]) => mockResourceUpdate(...args),
    },
  };
});

vi.mock("./lib/reminders-api.js", async () => {
  const actual =
    await vi.importActual<typeof import("./lib/reminders-api.js")>("./lib/reminders-api.js");
  return {
    ...actual,
    remindersApi: {
      ...actual.remindersApi,
      complete: (...args: unknown[]) => mockReminderComplete(...args),
    },
  };
});

vi.mock("./lib/notifications-api.js", () => ({
  notificationsApi: {
    markRead: (...args: unknown[]) => mockNotificationMarkRead(...args),
    getPreferences: vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        inAppRemindersEnabled: true,
        emailRemindersEnabled: false,
        emailVerified: true,
        reminderEmailConfigured: true,
      },
    }),
  },
}));

import { isDashboardResponse } from "./lib/dashboard-api.js";
import { AccountSettingsPage } from "./pages/AccountPages.js";
import { DashboardPage } from "./pages/DashboardPage.js";

function renderDashboard(client?: QueryClient) {
  const qc =
    client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <DashboardPage />
      </QueryClientProvider>,
    ),
  };
}

function sampleDashboard(overrides: Partial<DashboardResponseDto> = {}): DashboardResponseDto {
  return {
    serverTime: "2027-01-10T10:00:00.000Z",
    accountTimezone: "UTC",
    previewLimit: 5,
    summary: {
      activeResources: 2,
      archivedResources: 0,
      unreviewedResources: 1,
      reviewedResources: 1,
      completedResources: 0,
      favourites: 1,
      upcomingReminders: 1,
      overdueReminders: 1,
      processingActive: 1,
      unreadNotifications: 1,
    },
    processing: {
      activeTotal: 1,
      extractionWaiting: 1,
      extractionCompleted: 1,
      extractionFailedOrLimited: 0,
      enrichmentWaiting: 0,
      enrichmentCompleted: 0,
      enrichmentFailed: 0,
      enrichmentQuotaLimited: 0,
      enrichmentDisabled: 0,
      pendingAutoEnrichment: 0,
      manualResources: 0,
      serverAiAvailable: false,
      userAiEnabled: false,
      items: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          originalUrl: "https://example.com/queued",
          normalisedUrl: "https://example.com/queued",
          title: "Queued Paper",
          categoryName: "Research",
          extractionStatus: "queued",
          extractionErrorCode: null,
          enrichmentStatus: "not_requested",
          enrichmentErrorCode: null,
          autoEnrichmentPending: false,
          updatedAt: "2027-01-10T09:50:00.000Z",
        },
      ],
    },
    recentResources: [
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        originalUrl: "https://example.com/xss",
        normalisedUrl: "https://example.com/xss",
        title: "<script>alert(1)</script> Safe Title",
        categoryId: null,
        categoryName: null,
        isFavourite: true,
        status: "active",
        progressStatus: "unreviewed",
        version: 1,
        createdAt: "2027-01-10T09:00:00.000Z",
        updatedAt: "2027-01-10T09:00:00.000Z",
        extractionStatus: "extracted",
        enrichmentStatus: "not_requested",
        activeReminder: null,
      },
    ],
    overdueReminders: [
      {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        resourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        dueAt: "2027-01-09T10:00:00.000Z",
        scheduledTimezone: "UTC",
        isOverdue: true,
        version: 1,
        source: "manual",
        resource: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          title: "Overdue Link",
          originalUrl: "https://example.com/overdue",
          normalisedUrl: "https://example.com/overdue",
          categoryName: "Work",
          progressStatus: "unreviewed",
          isFavourite: false,
          version: 1,
        },
      },
    ],
    upcomingReminders: [
      {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        dueAt: "2027-01-12T10:00:00.000Z",
        scheduledTimezone: "UTC",
        isOverdue: false,
        version: 1,
        source: "manual",
        resource: {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Upcoming Link",
          originalUrl: "https://example.com/upcoming",
          normalisedUrl: "https://example.com/upcoming",
          categoryName: null,
          progressStatus: "reviewed",
          isFavourite: false,
          version: 1,
        },
      },
    ],
    favourites: [
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        originalUrl: "https://example.com/xss",
        normalisedUrl: "https://example.com/xss",
        title: "<script>alert(1)</script> Safe Title",
        categoryId: null,
        categoryName: null,
        isFavourite: true,
        status: "active",
        progressStatus: "unreviewed",
        version: 1,
        createdAt: "2027-01-10T09:00:00.000Z",
        updatedAt: "2027-01-10T09:00:00.000Z",
        extractionStatus: "extracted",
        enrichmentStatus: "not_requested",
        activeReminder: null,
      },
    ],
    inboxResources: [
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        originalUrl: "https://example.com/xss",
        normalisedUrl: "https://example.com/xss",
        title: "<script>alert(1)</script> Safe Title",
        categoryId: null,
        categoryName: null,
        isFavourite: true,
        status: "active",
        progressStatus: "unreviewed",
        version: 1,
        createdAt: "2027-01-10T09:00:00.000Z",
        updatedAt: "2027-01-10T09:00:00.000Z",
        extractionStatus: "extracted",
        enrichmentStatus: "not_requested",
        activeReminder: null,
      },
    ],
    notifications: [
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        resourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        reminderId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        kind: "reminder_due",
        title: "Reminder Due Alert",
        dueAt: "2027-01-09T10:00:00.000Z",
        scheduledTimezone: "UTC",
        resourceStatus: "active",
        readAt: null,
        createdAt: "2027-01-09T10:01:00.000Z",
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  mockIsCurrentSessionImpl = () => true;
  vi.clearAllMocks();
});

describe("Stage 13 DashboardPage & cache invalidation", () => {
  it("renders error state with Retry on API failure and NEVER fakes zero-count empty states", async () => {
    mockDashboardGet.mockResolvedValue({
      ok: false,
      status: 503,
      message: "Database temporarily unavailable.",
    });

    renderDashboard();
    expect(await screen.findByText("Unable to load dashboard")).toBeInTheDocument();
    expect(screen.getByText("Database temporarily unavailable.")).toBeInTheDocument();
    expect(screen.queryByText("Welcome to SaveDue")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("renders welcoming onboarding and honest empty states for a brand-new account", async () => {
    mockDashboardGet.mockResolvedValue({
      ok: true,
      status: 200,
      data: sampleDashboard({
        summary: {
          activeResources: 0,
          archivedResources: 0,
          unreviewedResources: 0,
          reviewedResources: 0,
          completedResources: 0,
          favourites: 0,
          upcomingReminders: 0,
          overdueReminders: 0,
          processingActive: 0,
          unreadNotifications: 0,
        },
        processing: {
          activeTotal: 0,
          extractionWaiting: 0,
          extractionCompleted: 0,
          extractionFailedOrLimited: 0,
          enrichmentWaiting: 0,
          enrichmentCompleted: 0,
          enrichmentFailed: 0,
          enrichmentQuotaLimited: 0,
          enrichmentDisabled: 0,
          pendingAutoEnrichment: 0,
          manualResources: 0,
          serverAiAvailable: true,
          userAiEnabled: false,
          items: [],
        },
        recentResources: [],
        overdueReminders: [],
        upcomingReminders: [],
        favourites: [],
        inboxResources: [],
        notifications: [],
      }),
    });

    renderDashboard();
    expect(await screen.findByText("Welcome to SaveDue")).toBeInTheDocument();
    expect(screen.getByText("No overdue reminders")).toBeInTheDocument();
    expect(screen.getByText("No upcoming reminders")).toBeInTheDocument();
    expect(screen.getByText("Inbox is empty")).toBeInTheDocument();
    expect(screen.getByText("No favourites yet")).toBeInTheDocument();
    expect(screen.getByText("No active processing")).toBeInTheDocument();
    expect(screen.getByText("No notifications yet")).toBeInTheDocument();
    expect(screen.getByText(/AI enrichment is turned off/i)).toBeInTheDocument();
  });

  it("renders XSS titles strictly as plain text, honours AI unavailable notice, and never auto-marks notifications read", async () => {
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: sampleDashboard() });
    mockNotificationMarkRead.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        notification: {
          ...sampleDashboard().notifications[0]!,
          readAt: "2027-01-10T10:05:00.000Z",
        },
        unreadCount: 0,
      },
    });

    renderDashboard();

    const titles = await screen.findAllByText("<script>alert(1)</script> Safe Title");
    expect(titles.length).toBeGreaterThanOrEqual(1);
    const overdueHeading = screen.getByRole("heading", { name: "Overdue reminders" });
    const overdueSection = overdueHeading.closest("section")!;
    expect(within(overdueSection).getByText("Overdue")).toBeInTheDocument();
    const upcomingHeading = screen.getByRole("heading", { name: "Upcoming reminders" });
    const upcomingSection = upcomingHeading.closest("section")!;
    expect(within(upcomingSection).getByText("Scheduled")).toBeInTheDocument();
    expect(screen.getByText(/AI suggestions are currently unavailable/i)).toBeInTheDocument();
    expect(mockNotificationMarkRead).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => {
      expect(mockNotificationMarkRead).toHaveBeenCalledWith("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    });
  });

  it("handles Quick Save validation, query privacy hint, duplicate 409 link, and successful save", async () => {
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: sampleDashboard() });
    renderDashboard();

    const input = await screen.findByLabelText(/Link URL/i);
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText(/only http/i)).toBeInTheDocument();
    expect(mockResourceCreate).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "https://example.com/private?token=secret" } });
    expect(screen.getByText(/Query parameters detected/i)).toBeInTheDocument();

    mockResourceCreate.mockResolvedValueOnce({
      ok: false,
      status: 409,
      errorCode: "RESOURCE_DUPLICATE",
      existingResourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      message: "Duplicate",
    });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText("Open existing saved link")).toBeInTheDocument();

    mockResourceCreate.mockResolvedValueOnce({
      ok: true,
      status: 201,
      data: { id: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save link" }));
    expect(await screen.findByText(/Link saved to your Inbox/i)).toBeInTheDocument();
  });

  it("invalidates strictly the scoped user's dashboard query key", async () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    await invalidateDashboard(qc, "user-alice");
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.dashboard("user-alice") });
    await invalidateDashboard(qc, "");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("FIX-S13R-01: renders pending auto-enrichment reconciliation honestly without calling it queued", async () => {
    mockDashboardGet.mockResolvedValue({
      ok: true,
      status: 200,
      data: sampleDashboard({
        processing: {
          ...sampleDashboard().processing,
          serverAiAvailable: true,
          userAiEnabled: true,
          pendingAutoEnrichment: 1,
          items: [
            {
              ...sampleDashboard().processing.items[0]!,
              extractionStatus: "extracted",
              enrichmentStatus: "not_requested",
              autoEnrichmentPending: true,
            },
          ],
        },
      }),
    });
    renderDashboard();
    expect(await screen.findByText("Waiting for AI")).toBeInTheDocument();
    expect(screen.getByText("Preparing for AI")).toBeInTheDocument();
    expect(screen.queryByText("AI queued")).not.toBeInTheDocument();
  });

  it("FIX-S13R-02: preserves previous valid dashboard data on transient refresh failure and syncs unread count", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    mockDashboardGet.mockResolvedValueOnce({ ok: true, status: 200, data: sampleDashboard() });
    renderDashboard(qc);

    expect(await screen.findByRole("heading", { name: "Inbox triage" })).toBeInTheDocument();
    expect(qc.getQueryData(queryKeys.notificationUnreadCount("user-alice"))).toEqual({
      unreadCount: 1,
      serverTime: "2027-01-10T10:00:00.000Z",
    });

    mockDashboardGet.mockResolvedValueOnce({
      ok: false,
      status: 503,
      message: "Temporary timeout during refresh.",
    });
    await qc.refetchQueries({ queryKey: queryKeys.dashboard("user-alice") });

    expect(await screen.findByText("Refresh paused")).toBeInTheDocument();
    expect(screen.getByText("Temporary timeout during refresh.")).toBeInTheDocument();
    // Prior valid content remains rendered (never wiped out on transient refresh failure)
    expect(screen.getByRole("heading", { name: "Inbox triage" })).toBeInTheDocument();
  });

  it("FIX-S13R-03: invalidates reminders on resource completion and invalidates dashboard/reminders on timezone change", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: sampleDashboard() });
    mockResourceUpdate.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        ...sampleDashboard().inboxResources[0]!,
        progressStatus: "completed",
        version: 2,
      },
    });

    renderDashboard(qc);
    await screen.findByRole("heading", { name: "Inbox triage" });
    fireEvent.click(screen.getByRole("button", { name: "Mark completed" }));
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.reminders("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.dashboard("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.resourceList("user-alice"),
      });
    });

    cleanup();
    invalidateSpy.mockClear();
    mockUpdateProfile.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        user: {
          id: "user-alice",
          name: "Alice",
          email: "alice@example.invalid",
          emailVerified: true,
        },
        preferences: { timezone: "America/New_York", updatedAt: "2027-01-10T10:10:00.000Z" },
        session: { id: "sess-1" },
      },
    });
    render(
      <QueryClientProvider client={qc}>
        <AccountSettingsPage />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText(/^Timezone$/i), {
      target: { value: "America/New_York" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save profile|Save changes/i }));
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.dashboard("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.reminders("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.resourceList("user-alice"),
      });
    });
  });

  it("FIX-S13R-04: Processing stat tile stays on /app/dashboard, scrolls to section, and moves focus", async () => {
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: sampleDashboard() });
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    renderDashboard();

    const processingTile = await screen.findByRole("button", { name: /Processing/i });
    fireEvent.click(processingTile);

    expect(scrollSpy).toHaveBeenCalledTimes(1);
    const heading = screen.getByRole("heading", { name: "Processing overview" });
    expect(document.activeElement).toBe(heading);
  });

  it("FIX-S13R-05: rejects malformed processing items, invalid counters, unknown statuses, and bad nested reminder data", () => {
    expect(isDashboardResponse(sampleDashboard())).toBe(true);

    const negCounter = sampleDashboard();
    negCounter.summary.activeResources = -1;
    expect(isDashboardResponse(negCounter)).toBe(false);

    const floatCounter = sampleDashboard();
    floatCounter.processing.enrichmentCompleted = 1.5;
    expect(isDashboardResponse(floatCounter)).toBe(false);

    const badProcItem = sampleDashboard();
    (badProcItem.processing.items[0] as Record<string, unknown>).autoEnrichmentPending = "yes";
    expect(isDashboardResponse(badProcItem)).toBe(false);

    const unknownExtStatus = sampleDashboard();
    (unknownExtStatus.recentResources[0] as Record<string, unknown>).extractionStatus = "mystery";
    expect(isDashboardResponse(unknownExtStatus)).toBe(false);

    const unknownEnrStatus = sampleDashboard();
    (unknownEnrStatus.processing.items[0] as Record<string, unknown>).enrichmentStatus = "stuck";
    expect(isDashboardResponse(unknownEnrStatus)).toBe(false);

    const badActiveReminder = sampleDashboard();
    (badActiveReminder.recentResources[0] as Record<string, unknown>).activeReminder = {
      id: "r1",
      dueAt: "not-a-date",
      scheduledTimezone: "UTC",
      isOverdue: false,
      version: 1,
    };
    expect(isDashboardResponse(badActiveReminder)).toBe(false);

    const badNestedReminder = sampleDashboard();
    (badNestedReminder.overdueReminders[0] as Record<string, unknown>).source = "invented";
    expect(isDashboardResponse(badNestedReminder)).toBe(false);

    const badNestedReminderRes = sampleDashboard();
    (badNestedReminderRes.upcomingReminders[0]!.resource as Record<string, unknown>).version = 0;
    expect(isDashboardResponse(badNestedReminderRes)).toBe(false);

    const badNotifStatus = sampleDashboard();
    (badNotifStatus.notifications[0] as Record<string, unknown>).resourceStatus = "deleted";
    expect(isDashboardResponse(badNotifStatus)).toBe(false);
  });

  it("Stage 13-R2: accepts valid supplementary Unicode category names and notification titles across all preview locations and rejects over-limit values", async () => {
    const cat41 = "📚".repeat(41); // 41 code points, 82 UTF-16 code units
    const cat81 = "📚".repeat(81);
    const notif130 = "📚".repeat(130); // 130 code points, 260 UTF-16 code units
    const notif241 = "📚".repeat(241);

    const unicodePayload = sampleDashboard();
    unicodePayload.recentResources[0]!.categoryName = cat41;
    unicodePayload.favourites[0]!.categoryName = cat41;
    unicodePayload.inboxResources[0]!.categoryName = cat41;
    unicodePayload.processing.items[0]!.categoryName = cat41;
    unicodePayload.overdueReminders[0]!.resource.categoryName = cat41;
    unicodePayload.upcomingReminders[0]!.resource.categoryName = cat41;
    unicodePayload.notifications[0]!.title = notif130;
    expect(isDashboardResponse(unicodePayload)).toBe(true);

    const overCat = sampleDashboard();
    overCat.recentResources[0]!.categoryName = cat81;
    expect(isDashboardResponse(overCat)).toBe(false);

    const overNotif = sampleDashboard();
    overNotif.notifications[0]!.title = notif241;
    expect(isDashboardResponse(overNotif)).toBe(false);

    // Real DashboardPage renders the valid Unicode category & notification title cleanly
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: unicodePayload });
    renderDashboard();
    expect(await screen.findByText(notif130)).toBeInTheDocument();
    expect((await screen.findAllByText(cat41)).length).toBeGreaterThanOrEqual(1);
  });

  it("Stage 13-R2: invalidates notifications when archiving a resource from Dashboard", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    mockDashboardGet.mockResolvedValue({ ok: true, status: 200, data: sampleDashboard() });
    mockResourceUpdate.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        ...sampleDashboard().inboxResources[0]!,
        status: "archived",
        version: 2,
      },
    });

    renderDashboard(qc);
    await screen.findByRole("heading", { name: "Inbox triage" });
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Archive link" }));
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.notifications("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.reminders("user-alice"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: queryKeys.dashboard("user-alice"),
      });
    });
  });

  it("Stage 13-R2: ignores delayed 401 from an invalidated session generation without clearing or redirecting the active session", async () => {
    let resolveDelayed!: (value: unknown) => void;
    mockDashboardGet.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelayed = resolve;
        }),
    );

    renderDashboard();
    await waitFor(() => expect(mockDashboardGet).toHaveBeenCalledTimes(1));

    // Simulate account/session switch occurring before the in-flight dashboard request fails
    mockIsCurrentSessionImpl = () => false;
    resolveDelayed({
      ok: false,
      status: 401,
      message: "Old session expired",
    });

    await new Promise((r) => setTimeout(r, 25));
    expect(mockClearAccount).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
