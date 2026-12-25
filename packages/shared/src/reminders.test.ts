import { describe, expect, it } from "vitest";
import {
  addLocalCalendarDays,
  computeSnoozePreset,
  formatUtcOffsetLabel,
  formatUtcToLocalInputs,
  getEligibleAiDeadlineDate,
  isReminderOverdue,
  isReminderTerminal,
  resolveLocalDateTimeToUtc,
  validateReminderBounds,
} from "./reminders.js";
import {
  createReminderRequestSchema,
  snoozeReminderRequestSchema,
  updateReminderRequestSchema,
} from "./reminders-schemas.js";

describe("timezone and calendar reminder conversion", () => {
  it("converts valid UTC, fractional-hour, and leap-year local dates deterministically", () => {
    const utcRes = resolveLocalDateTimeToUtc("2026-06-15", "14:30", "UTC");
    expect(utcRes.ok).toBe(true);
    if (utcRes.ok) {
      expect(utcRes.utcIso).toBe("2026-06-15T14:30:00.000Z");
      expect(utcRes.offsetLabel).toBe("UTC+00:00");
      expect(utcRes.wasAmbiguous).toBe(false);
    }

    const istRes = resolveLocalDateTimeToUtc("2026-06-15", "15:00", "Asia/Kolkata");
    expect(istRes.ok).toBe(true);
    if (istRes.ok) {
      expect(istRes.utcIso).toBe("2026-06-15T09:30:00.000Z");
      expect(istRes.offsetMinutes).toBe(330);
      expect(istRes.offsetLabel).toBe("UTC+05:30");
    }

    const nptRes = resolveLocalDateTimeToUtc("2026-06-15", "12:00", "Asia/Kathmandu");
    expect(nptRes.ok).toBe(true);
    if (nptRes.ok) {
      expect(nptRes.utcIso).toBe("2026-06-15T06:15:00.000Z");
      expect(nptRes.offsetMinutes).toBe(345);
    }

    // Leap year valid; non-leap year rejected.
    expect(resolveLocalDateTimeToUtc("2028-02-29", "09:00", "UTC").ok).toBe(true);
    const badLeap = resolveLocalDateTimeToUtc("2026-02-29", "09:00", "UTC");
    expect(badLeap.ok).toBe(false);
    if (!badLeap.ok) expect(badLeap.reason).toBe("invalid_date");

    // Month / year boundary & invalid dates/times.
    expect(addLocalCalendarDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(resolveLocalDateTimeToUtc("2026-13-01", "09:00", "UTC").ok).toBe(false);
    expect(resolveLocalDateTimeToUtc("2026-06-15", "24:00", "UTC").ok).toBe(false);
    expect(resolveLocalDateTimeToUtc("2026-06-15", "09:60", "UTC").ok).toBe(false);
    expect(resolveLocalDateTimeToUtc("2026-06-15", "09:00", "Mars/Olympus").ok).toBe(false);
  });

  it("rejects nonexistent spring-forward DST wall-clock times without shifting", () => {
    const nyGap = resolveLocalDateTimeToUtc("2026-03-08", "02:30", "America/New_York");
    expect(nyGap.ok).toBe(false);
    if (!nyGap.ok) expect(nyGap.reason).toBe("nonexistent_local_time");

    const londonGap = resolveLocalDateTimeToUtc("2026-03-29", "01:30", "Europe/London");
    expect(londonGap.ok).toBe(false);
    if (!londonGap.ok) expect(londonGap.reason).toBe("nonexistent_local_time");

    // Half-hour DST spring forward (Australia/Lord_Howe jumps 02:00 -> 02:30 on 2026-10-04).
    const lhGap = resolveLocalDateTimeToUtc("2026-10-04", "02:15", "Australia/Lord_Howe");
    expect(lhGap.ok).toBe(false);
    if (!lhGap.ok) expect(lhGap.reason).toBe("nonexistent_local_time");
  });

  it("requires explicit disambiguation or matching offset for ambiguous fall-back times", () => {
    const nyAmb = resolveLocalDateTimeToUtc("2026-11-01", "01:30", "America/New_York");
    expect(nyAmb.ok).toBe(false);
    if (!nyAmb.ok) {
      expect(nyAmb.reason).toBe("ambiguous_local_time");
      expect(nyAmb.candidates).toHaveLength(2);
      expect(nyAmb.candidates?.[0]).toMatchObject({
        occurrence: "earlier",
        utcIso: "2026-11-01T05:30:00.000Z",
        offsetMinutes: -240,
      });
      expect(nyAmb.candidates?.[1]).toMatchObject({
        occurrence: "later",
        utcIso: "2026-11-01T06:30:00.000Z",
        offsetMinutes: -300,
      });
    }

    const earlier = resolveLocalDateTimeToUtc("2026-11-01", "01:30", "America/New_York", {
      disambiguation: "earlier",
    });
    expect(earlier.ok && earlier.utcIso).toBe("2026-11-01T05:30:00.000Z");

    const later = resolveLocalDateTimeToUtc("2026-11-01", "01:30", "America/New_York", {
      disambiguation: "later",
      expectedOffsetMinutes: -300,
    });
    expect(later.ok && later.utcIso).toBe("2026-11-01T06:30:00.000Z");

    // Disagreeing occurrence + offset must be rejected.
    const mismatch = resolveLocalDateTimeToUtc("2026-11-01", "01:30", "America/New_York", {
      disambiguation: "earlier",
      expectedOffsetMinutes: -300,
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.reason).toBe("offset_mismatch");

    // Europe/London fall-back (2026-10-25 01:30 BST +01:00 vs GMT +00:00).
    const lonAmb = resolveLocalDateTimeToUtc("2026-10-25", "01:30", "Europe/London");
    expect(lonAmb.ok).toBe(false);
    if (!lonAmb.ok) {
      expect(lonAmb.candidates?.map((c) => c.utcIso)).toEqual([
        "2026-10-25T00:30:00.000Z",
        "2026-10-25T01:30:00.000Z",
      ]);
    }

    // Half-hour DST fall-back (Australia/Lord_Howe 2026-04-05 01:45 occurs twice: +11:00 and +10:30).
    const lhAmb = resolveLocalDateTimeToUtc("2026-04-05", "01:45", "Australia/Lord_Howe");
    expect(lhAmb.ok).toBe(false);
    if (!lhAmb.ok) {
      expect(lhAmb.reason).toBe("ambiguous_local_time");
      expect(lhAmb.candidates?.map((c) => c.offsetMinutes)).toEqual([660, 630]);
    }

    // Valid unambiguous time with wrong expectedOffsetMinutes must fail.
    const wrongOff = resolveLocalDateTimeToUtc("2026-06-15", "09:00", "Asia/Kolkata", {
      expectedOffsetMinutes: 0,
    });
    expect(wrongOff.ok).toBe(false);
    if (!wrongOff.ok) expect(wrongOff.reason).toBe("offset_mismatch");
  });

  it("formats UTC instants back to local inputs and offset labels", () => {
    expect(formatUtcOffsetLabel(330)).toBe("UTC+05:30");
    expect(formatUtcOffsetLabel(-240)).toBe("UTC-04:00");
    expect(formatUtcOffsetLabel(0)).toBe("UTC+00:00");
    const back = formatUtcToLocalInputs("2026-06-15T09:30:00.000Z", "Asia/Kolkata");
    expect(back).toEqual({
      localDate: "2026-06-15",
      localTime: "15:00",
      offsetMinutes: 330,
      offsetLabel: "UTC+05:30",
    });
  });

  it("computes duration snoozes and calendar-aware tomorrow snoozes across DST", () => {
    // 2026-03-07 20:00 EST (2026-03-08 01:00 UTC) -> tomorrow 09:00 EDT (2026-03-08 13:00 UTC, 23h later!)
    const nowUtc = new Date("2026-03-08T01:00:00.000Z");
    const s15 = computeSnoozePreset("15m", nowUtc, "America/New_York");
    expect(s15.ok && s15.utcIso).toBe("2026-03-08T01:15:00.000Z");

    const s1h = computeSnoozePreset("1h", nowUtc, "America/New_York");
    expect(s1h.ok && s1h.utcIso).toBe("2026-03-08T02:00:00.000Z");

    const tom = computeSnoozePreset("tomorrow", nowUtc, "America/New_York");
    expect(tom.ok && tom.utcIso).toBe("2026-03-08T13:00:00.000Z");
    if (tom.ok) expect(tom.offsetLabel).toBe("UTC-04:00");
  });

  it("enforces bounds, overdue threshold, and terminal status helpers", () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    expect(validateReminderBounds(now, now).valid).toBe(false);
    expect(validateReminderBounds(new Date("2026-12-25T09:59:59.000Z"), now).valid).toBe(false);
    expect(validateReminderBounds(new Date("2026-12-25T10:00:01.000Z"), now).valid).toBe(true);
    expect(validateReminderBounds(new Date("2037-01-01T00:00:00.000Z"), now).valid).toBe(false);

    expect(isReminderOverdue("scheduled", now, now)).toBe(true);
    expect(isReminderOverdue("scheduled", new Date("2026-12-25T10:00:01.000Z"), now)).toBe(false);
    expect(isReminderOverdue("completed", new Date("2020-01-01T00:00:00.000Z"), now)).toBe(false);
    expect(isReminderOverdue("cancelled", new Date("2020-01-01T00:00:00.000Z"), now)).toBe(false);
    expect(isReminderTerminal("completed")).toBe(true);
    expect(isReminderTerminal("cancelled")).toBe(true);
    expect(isReminderTerminal("scheduled")).toBe(false);
  });

  it("enforces AI deadline eligibility and never falls back when corrected date is cleared", () => {
    expect(
      getEligibleAiDeadlineDate({
        dateIso: "2027-01-15",
        reviewStatus: "pending",
        correctedDateIso: null,
      }),
    ).toEqual({ eligible: false, confirmedDateIso: null });

    expect(
      getEligibleAiDeadlineDate({
        dateIso: "2027-01-15",
        reviewStatus: "rejected",
        correctedDateIso: null,
      }),
    ).toEqual({ eligible: false, confirmedDateIso: null });

    expect(
      getEligibleAiDeadlineDate({
        dateIso: "2027-01-15",
        reviewStatus: "accepted",
        correctedDateIso: null,
      }),
    ).toEqual({ eligible: true, confirmedDateIso: "2027-01-15" });

    expect(
      getEligibleAiDeadlineDate({
        dateIso: "2027-01-15",
        reviewStatus: "corrected",
        correctedDateIso: "2027-02-01",
      }),
    ).toEqual({ eligible: true, confirmedDateIso: "2027-02-01" });

    // Cleared date must NEVER fall back to original AI dateIso!
    expect(
      getEligibleAiDeadlineDate({
        dateIso: "2027-01-15",
        reviewStatus: "corrected",
        correctedDateIso: null,
      }),
    ).toEqual({ eligible: true, confirmedDateIso: null });
  });

  it("validates strict reminder request schemas", () => {
    expect(
      createReminderRequestSchema.safeParse({
        localDate: "2027-01-10",
        localTime: "09:30",
        expectedTimezone: "Asia/Kolkata",
        extraKey: true,
      }).success,
    ).toBe(false);

    // FIX-S11R-01: expectedTimezone is required on all wall-clock scheduling schemas.
    expect(
      createReminderRequestSchema.safeParse({
        localDate: "2027-01-10",
        localTime: "09:30",
      }).success,
    ).toBe(false);

    expect(
      updateReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        localDate: "2027-01-10",
        localTime: "09:30",
      }).success,
    ).toBe(false);

    expect(
      snoozeReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        mode: "tomorrow",
      }).success,
    ).toBe(false);

    expect(
      snoozeReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        mode: "custom",
        localDate: "2027-01-10",
        localTime: "09:30",
      }).success,
    ).toBe(false);

    // Relative duration snoozes must reject timezone/DST parameters.
    expect(
      snoozeReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        mode: "15m",
        expectedTimezone: "UTC",
      }).success,
    ).toBe(false);

    expect(
      snoozeReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        mode: "15m",
        localDate: "2027-01-10",
      }).success,
    ).toBe(false);

    expect(
      snoozeReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        mode: "custom",
        expectedTimezone: "UTC",
      }).success,
    ).toBe(false);

    expect(
      updateReminderRequestSchema.safeParse({
        reminderId: "00000000-0000-4000-8000-000000000001",
        expectedVersion: 0,
        localDate: "2027-01-10",
        localTime: "09:30",
        expectedTimezone: "UTC",
      }).success,
    ).toBe(false);
  });
});
