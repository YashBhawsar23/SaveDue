import { describe, expect, it } from "vitest";
import {
  DELIVERY_STATUSES,
  buildReminderEmailTemplate,
  buildReminderOccurrenceKey,
  isValidUnsubscribeTokenFormat,
  listNotificationsQuerySchema,
  markAllReadRequestSchema,
  sanitizeNotificationPlainText,
  updateNotificationPreferencesRequestSchema,
  validateTrustedAppOrigin,
} from "./index.js";

describe("Stage 12 / 12-R shared notification helpers & schemas", () => {
  it("builds deterministic occurrence identity matching Stage 11 contract and exposes quota_deferred", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const ts = 1798765432123;
    expect(buildReminderOccurrenceKey(id, ts, "in_app")).toBe(`reminder:${id}:${ts}:in_app`);
    expect(buildReminderOccurrenceKey(id, ts, "email")).toBe(`reminder:${id}:${ts}:email`);
    expect(DELIVERY_STATUSES).toContain("quota_deferred");
  });

  it("FIX-S12R-06: builds privacy-preserving generic email templates that never leak user titles or URLs", () => {
    expect(sanitizeNotificationPlainText("Title\r\nBcc: evil@attacker.invalid")).toBe(
      "Title Bcc: evil@attacker.invalid",
    );
    expect(sanitizeNotificationPlainText("   \n\t  ")).toBe("Saved link");

    const canary = "CANARY_S12R_SECRET";
    const tpl = buildReminderEmailTemplate({
      dueAtIso: "2027-06-15T03:30:00.000Z",
      scheduledTimezone: "Asia/Kolkata",
      appPublicOrigin: "https://savedue.example.invalid/",
      unsubscribeUrl: "https://savedue.example.invalid/unsubscribe?token=abc_123",
    });

    expect(tpl.subject).toBe("[SaveDue] You have a reminder due");
    expect(tpl.subject).not.toMatch(/[\r\n]/);
    expect(tpl.subject).not.toContain(canary);
    expect(tpl.text).not.toContain(canary);
    expect(tpl.text).toContain("2027-06-15 09:00");
    expect(tpl.text).toContain("Asia/Kolkata");
    expect(tpl.text).toContain("https://savedue.example.invalid/app/reminders");
    expect(tpl.text).toContain("https://savedue.example.invalid/settings");
    expect(tpl.text).toContain("https://savedue.example.invalid/unsubscribe?token=abc_123");
    expect(tpl.text).toContain("never includes saved titles, private notes, or saved link URLs");
  });

  it("FIX-S12R-06: strictly validates trusted app origins rejecting userinfo, path, query, fragment, and bad schemes", () => {
    expect(validateTrustedAppOrigin("https://savedue.example.invalid")).toEqual({
      ok: true,
      origin: "https://savedue.example.invalid",
    });
    expect(validateTrustedAppOrigin("https://savedue.example.invalid/")).toEqual({
      ok: true,
      origin: "https://savedue.example.invalid",
    });
    expect(validateTrustedAppOrigin("http://127.0.0.1:5173")).toEqual({
      ok: true,
      origin: "http://127.0.0.1:5173",
    });
    expect(validateTrustedAppOrigin("https://user:pass@savedue.example.invalid").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid/subpath").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid?next=evil").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid#frag").ok).toBe(false);
    expect(validateTrustedAppOrigin("javascript:alert(1)").ok).toBe(false);
    expect(validateTrustedAppOrigin("ftp://savedue.example.invalid").ok).toBe(false);
  });

  it("validates unsubscribe tokens and notification schemas strictly", () => {
    expect(isValidUnsubscribeTokenFormat("A".repeat(43))).toBe(true);
    expect(isValidUnsubscribeTokenFormat("short")).toBe(false);
    expect(isValidUnsubscribeTokenFormat("bad token with spaces " + "A".repeat(30))).toBe(false);

    expect(listNotificationsQuerySchema.parse({})).toEqual({ view: "all", limit: 25 });
    expect(listNotificationsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(markAllReadRequestSchema.safeParse({ extra: true }).success).toBe(false);
    expect(updateNotificationPreferencesRequestSchema.safeParse({}).success).toBe(false);
    expect(
      updateNotificationPreferencesRequestSchema.safeParse({ emailRemindersEnabled: true }).success,
    ).toBe(true);
  });
});
