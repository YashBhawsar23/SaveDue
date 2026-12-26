import { describe, expect, it } from "vitest";
import { DASHBOARD_PREVIEW_LIMIT, dashboardResponseSchema } from "./index.js";

const SAMPLE_UUID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_ISO = "2027-01-01T10:00:00.000Z";

function makeValidDashboard() {
  return {
    serverTime: SAMPLE_ISO,
    accountTimezone: "UTC",
    previewLimit: DASHBOARD_PREVIEW_LIMIT,
    summary: {
      activeResources: 2,
      archivedResources: 1,
      unreviewedResources: 1,
      reviewedResources: 1,
      completedResources: 0,
      favourites: 1,
      upcomingReminders: 1,
      overdueReminders: 0,
      processingActive: 1,
      unreadNotifications: 1,
    },
    processing: {
      activeTotal: 1,
      extractionWaiting: 1,
      extractionCompleted: 1,
      extractionFailedOrLimited: 0,
      enrichmentWaiting: 0,
      enrichmentCompleted: 1,
      enrichmentFailed: 0,
      enrichmentQuotaLimited: 0,
      enrichmentDisabled: 0,
      pendingAutoEnrichment: 0,
      manualResources: 0,
      serverAiAvailable: true,
      userAiEnabled: true,
      items: [
        {
          id: SAMPLE_UUID,
          originalUrl: "https://example.com/item",
          normalisedUrl: "https://example.com/item",
          title: "Example Item",
          categoryName: "Reading",
          extractionStatus: "queued" as const,
          extractionErrorCode: null,
          enrichmentStatus: "not_requested" as const,
          enrichmentErrorCode: null,
          autoEnrichmentPending: false,
          updatedAt: SAMPLE_ISO,
        },
      ],
    },
    recentResources: [],
    upcomingReminders: [],
    overdueReminders: [],
    favourites: [],
    inboxResources: [],
    notifications: [],
  };
}

describe("Stage 13 shared dashboard contract", () => {
  it("accepts a valid compact owner-scoped dashboard payload", () => {
    const parsed = dashboardResponseSchema.safeParse(makeValidDashboard());
    expect(parsed.success).toBe(true);
  });

  it("rejects negative counts, oversized preview arrays, and invalid timestamps", () => {
    const neg = makeValidDashboard();
    neg.summary.activeResources = -1;
    expect(dashboardResponseSchema.safeParse(neg).success).toBe(false);

    const tooMany = makeValidDashboard();
    tooMany.processing.items = Array.from({ length: DASHBOARD_PREVIEW_LIMIT + 1 }, () => ({
      ...tooMany.processing.items[0]!,
    }));
    expect(dashboardResponseSchema.safeParse(tooMany).success).toBe(false);

    const badTime = makeValidDashboard();
    badTime.serverTime = "not-a-timestamp";
    expect(dashboardResponseSchema.safeParse(badTime).success).toBe(false);

    const badStatus = makeValidDashboard();
    (badStatus.processing.items[0] as Record<string, unknown>).extractionStatus = "bogus";
    expect(dashboardResponseSchema.safeParse(badStatus).success).toBe(false);
  });

  it("validates supplementary Unicode fields by code points rather than UTF-16 code units", () => {
    const cat41 = "📚".repeat(41); // 41 code points, 82 UTF-16 units
    const cat80 = "📚".repeat(80);
    const cat81 = "📚".repeat(81);
    const notif130 = "📚".repeat(130); // 130 code points, 260 UTF-16 units
    const notif240 = "📚".repeat(240);
    const notif241 = "📚".repeat(241);

    const valid = makeValidDashboard();
    valid.processing.items[0]!.categoryName = cat41;
    (valid.recentResources as Array<Record<string, unknown>>).push({
      id: SAMPLE_UUID,
      originalUrl: "https://example.com/unicode",
      normalisedUrl: "https://example.com/unicode",
      title: "📖".repeat(300),
      categoryId: SAMPLE_UUID,
      categoryName: cat80,
      isFavourite: true,
      status: "active",
      progressStatus: "unreviewed",
      version: 1,
      createdAt: SAMPLE_ISO,
      updatedAt: SAMPLE_ISO,
      extractionStatus: "not_requested",
      enrichmentStatus: "not_requested",
      activeReminder: null,
    });
    (valid.notifications as Array<Record<string, unknown>>).push({
      id: SAMPLE_UUID,
      resourceId: SAMPLE_UUID,
      reminderId: SAMPLE_UUID,
      kind: "reminder_due",
      title: notif130,
      dueAt: SAMPLE_ISO,
      scheduledTimezone: "UTC",
      resourceStatus: "active",
      readAt: null,
      createdAt: SAMPLE_ISO,
    });
    expect(dashboardResponseSchema.safeParse(valid).success).toBe(true);

    const maxNotif = makeValidDashboard();
    (maxNotif.notifications as Array<Record<string, unknown>>).push({
      id: SAMPLE_UUID,
      resourceId: SAMPLE_UUID,
      reminderId: SAMPLE_UUID,
      kind: "reminder_due",
      title: notif240,
      dueAt: SAMPLE_ISO,
      scheduledTimezone: "UTC",
      resourceStatus: "active",
      readAt: null,
      createdAt: SAMPLE_ISO,
    });
    expect(dashboardResponseSchema.safeParse(maxNotif).success).toBe(true);

    const overCat = makeValidDashboard();
    overCat.processing.items[0]!.categoryName = cat81;
    expect(dashboardResponseSchema.safeParse(overCat).success).toBe(false);

    const overNotif = makeValidDashboard();
    (overNotif.notifications as Array<Record<string, unknown>>).push({
      id: SAMPLE_UUID,
      resourceId: SAMPLE_UUID,
      reminderId: SAMPLE_UUID,
      kind: "reminder_due",
      title: notif241,
      dueAt: SAMPLE_ISO,
      scheduledTimezone: "UTC",
      resourceStatus: "active",
      readAt: null,
      createdAt: SAMPLE_ISO,
    });
    expect(dashboardResponseSchema.safeParse(overNotif).success).toBe(false);
  });
});
