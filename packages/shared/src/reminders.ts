/**
 * Pure, Zod-free, browser-safe timezone-aware reminder scheduling helpers.
 *
 * Guarantees:
 * - Zero Node.js or external date-library dependencies (uses native `Intl.DateTimeFormat`).
 * - Never relies on server local timezone, browser local timezone, DB session timezone,
 *   or implicit `Date.parse()` of timezone-less strings.
 * - Handles fractional-hour offsets (e.g. Asia/Kolkata +05:30, Asia/Kathmandu +05:45),
 *   half-hour DST transitions (e.g. Australia/Lord_Howe), leap years, month/year
 *   boundaries, spring-forward nonexistent wall-clock times (explicitly rejected),
 *   and fall-back ambiguous repeated times (returns exact candidate occurrences and
 *   requires explicit disambiguation or offset confirmation).
 */

import { isValidIanaTimezone } from "./auth-validation.js";

export const REMINDER_STATUSES = ["scheduled", "completed", "cancelled"] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

export const REMINDER_SOURCES = ["manual", "ai_deadline"] as const;
export type ReminderSource = (typeof REMINDER_SOURCES)[number];

export const REMINDER_VIEWS = ["upcoming", "overdue"] as const;
export type ReminderView = (typeof REMINDER_VIEWS)[number];

export const REMINDER_DISAMBIGUATIONS = ["earlier", "later"] as const;
export type ReminderDisambiguation = (typeof REMINDER_DISAMBIGUATIONS)[number];

export const REMINDER_SNOOZE_MODES = ["15m", "1h", "tomorrow", "custom"] as const;
export type ReminderSnoozeMode = (typeof REMINDER_SNOOZE_MODES)[number];

export const REMINDER_LIMITS = {
  MIN_YEAR: 1970,
  MAX_YEAR: 2100,
  MAX_HORIZON_YEARS: 10,
  LIST_DEFAULT_LIMIT: 25,
  LIST_MAX_LIMIT: 100,
  CURSOR_MAX_LENGTH: 512,
  DEFAULT_TOMORROW_HOUR: 9,
  DEFAULT_TOMORROW_MINUTE: 0,
} as const;

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HM_RE = /^(\d{2}):(\d{2})$/;

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATTER_CACHE = 64;

function getWallFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  if (FORMATTER_CACHE.size >= MAX_FORMATTER_CACHE) {
    const oldest = FORMATTER_CACHE.keys().next().value;
    if (oldest !== undefined) FORMATTER_CACHE.delete(oldest);
  }
  FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

export interface LocalWallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function extractLocalWallParts(utcMs: number, timeZone: string): LocalWallParts {
  const formatter = getWallFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(utcMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
      default:
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

function wallPartsToPseudoUtcMs(parts: LocalWallParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/**
 * Formats an integer UTC offset in minutes as `UTC+05:30`, `UTC-04:00`, or `UTC+00:00`.
 */
export function formatUtcOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(Math.round(offsetMinutes));
  const hours = String(Math.floor(abs / 60)).padStart(2, "0");
  const mins = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${hours}:${mins}`;
}

export function parseLocalDateParts(
  localDate: string,
): { year: number; month: number; day: number } | null {
  if (typeof localDate !== "string") return null;
  const match = YMD_RE.exec(localDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < REMINDER_LIMITS.MIN_YEAR || year > REMINDER_LIMITS.MAX_YEAR) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function parseLocalTimeParts(localTime: string): { hour: number; minute: number } | null {
  if (typeof localTime !== "string") return null;
  const match = HM_RE.exec(localTime.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export interface AmbiguousTimeCandidate {
  occurrence: ReminderDisambiguation;
  utcIso: string;
  offsetMinutes: number;
  offsetLabel: string;
}

export type LocalDateTimeResolution =
  | {
      ok: true;
      utc: Date;
      utcIso: string;
      offsetMinutes: number;
      offsetLabel: string;
      resolvedOccurrence: ReminderDisambiguation | null;
      wasAmbiguous: boolean;
    }
  | {
      ok: false;
      reason:
        | "invalid_date"
        | "invalid_time"
        | "invalid_timezone"
        | "nonexistent_local_time"
        | "ambiguous_local_time"
        | "offset_mismatch";
      message: string;
      candidates?: AmbiguousTimeCandidate[];
    };

export interface ResolveLocalDateTimeOptions {
  disambiguation?: ReminderDisambiguation | undefined;
  expectedOffsetMinutes?: number | undefined;
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) and local wall-clock time (`HH:mm`)
 * interpreted strictly in an IANA timezone into an authoritative UTC `Date`.
 *
 * Strategy:
 * 1. Sample the IANA zone's exact UTC offset across `[targetPseudoUtc - 26h, +26h]`
 *    every 30 minutes to discover every active offset (covers fractional offsets,
 *    30-minute DST transitions like `Australia/Lord_Howe`, and full 24h+ date-line extremes).
 * 2. Compute `candidateUtc = targetPseudoUtc - offsetMs` for every distinct offset and
 *    verify round-trip equality (`extractLocalWallParts(candidateUtc, timeZone)`).
 * 3. 0 matches -> nonexistent spring-forward wall-clock time (explicitly rejected).
 * 4. >1 matches -> ambiguous fall-back repeated wall-clock time (requires explicit
 *    `disambiguation` or matching `expectedOffsetMinutes`).
 * 5. 1 match -> unambiguous; if `expectedOffsetMinutes` is supplied, validates it matches.
 */
export function resolveLocalDateTimeToUtc(
  localDate: string,
  localTime: string,
  timeZone: string,
  options: ResolveLocalDateTimeOptions = {},
): LocalDateTimeResolution {
  if (!isValidIanaTimezone(timeZone)) {
    return {
      ok: false,
      reason: "invalid_timezone",
      message: "Timezone must be a valid IANA timezone identifier.",
    };
  }
  const dateParts = parseLocalDateParts(localDate);
  if (!dateParts) {
    return {
      ok: false,
      reason: "invalid_date",
      message: "Enter a valid calendar date in YYYY-MM-DD format.",
    };
  }
  const timeParts = parseLocalTimeParts(localTime);
  if (!timeParts) {
    return {
      ok: false,
      reason: "invalid_time",
      message: "Enter a valid 24-hour time in HH:mm format.",
    };
  }

  const targetWall: LocalWallParts = {
    year: dateParts.year,
    month: dateParts.month,
    day: dateParts.day,
    hour: timeParts.hour,
    minute: timeParts.minute,
    second: 0,
  };
  const targetPseudoUtcMs = wallPartsToPseudoUtcMs(targetWall);

  // Sample offsets in 30-minute steps over +/-26 hours around target wall time.
  const offsetsMs = new Set<number>();
  const stepMs = 30 * 60_000;
  for (let delta = -26 * 3600_000; delta <= 26 * 3600_000; delta += stepMs) {
    const sampleUtcMs = targetPseudoUtcMs + delta;
    const sampleWallMs = wallPartsToPseudoUtcMs(extractLocalWallParts(sampleUtcMs, timeZone));
    offsetsMs.add(sampleWallMs - sampleUtcMs);
  }

  const matched = new Map<number, number>(); // utcMs -> offsetMinutes
  for (const offsetMs of offsetsMs) {
    const candidateUtcMs = targetPseudoUtcMs - offsetMs;
    const roundTrip = extractLocalWallParts(candidateUtcMs, timeZone);
    if (
      roundTrip.year === targetWall.year &&
      roundTrip.month === targetWall.month &&
      roundTrip.day === targetWall.day &&
      roundTrip.hour === targetWall.hour &&
      roundTrip.minute === targetWall.minute &&
      roundTrip.second === 0
    ) {
      matched.set(candidateUtcMs, Math.round(offsetMs / 60_000));
    }
  }

  const sortedUtcMs = Array.from(matched.keys()).sort((a, b) => a - b);

  if (sortedUtcMs.length === 0) {
    return {
      ok: false,
      reason: "nonexistent_local_time",
      message: `The local time ${localDate.trim()} ${localTime.trim()} does not exist in ${timeZone} due to a daylight saving time transition. Choose a valid time before or after the change.`,
    };
  }

  if (sortedUtcMs.length === 1) {
    const utcMs = sortedUtcMs[0]!;
    const offsetMinutes = matched.get(utcMs)!;
    if (
      options.expectedOffsetMinutes !== undefined &&
      Math.round(options.expectedOffsetMinutes) !== offsetMinutes
    ) {
      return {
        ok: false,
        reason: "offset_mismatch",
        message: `The timezone offset for ${timeZone} at ${localDate.trim()} ${localTime.trim()} is ${formatUtcOffsetLabel(offsetMinutes)}, which does not match the submitted offset. Please review and try again.`,
      };
    }
    const utc = new Date(utcMs);
    return {
      ok: true,
      utc,
      utcIso: utc.toISOString(),
      offsetMinutes,
      offsetLabel: formatUtcOffsetLabel(offsetMinutes),
      resolvedOccurrence: null,
      wasAmbiguous: false,
    };
  }

  // Repeated fall-back local time (typically 2 occurrences: earlier = DST, later = standard).
  const candidates: AmbiguousTimeCandidate[] = sortedUtcMs.map((utcMs, idx) => {
    const offsetMinutes = matched.get(utcMs)!;
    return {
      occurrence: idx === 0 ? "earlier" : "later",
      utcIso: new Date(utcMs).toISOString(),
      offsetMinutes,
      offsetLabel: formatUtcOffsetLabel(offsetMinutes),
    };
  });

  if (options.expectedOffsetMinutes !== undefined) {
    const targetOffset = Math.round(options.expectedOffsetMinutes);
    const matching = candidates.find((c) => c.offsetMinutes === targetOffset);
    if (!matching) {
      return {
        ok: false,
        reason: "offset_mismatch",
        message: `The submitted offset does not match either occurrence of ${localDate.trim()} ${localTime.trim()} in ${timeZone}.`,
        candidates,
      };
    }
    if (options.disambiguation && matching.occurrence !== options.disambiguation) {
      return {
        ok: false,
        reason: "offset_mismatch",
        message: `The selected occurrence and UTC offset do not agree for ${localDate.trim()} ${localTime.trim()} in ${timeZone}.`,
        candidates,
      };
    }
    const utc = new Date(matching.utcIso);
    return {
      ok: true,
      utc,
      utcIso: matching.utcIso,
      offsetMinutes: matching.offsetMinutes,
      offsetLabel: matching.offsetLabel,
      resolvedOccurrence: matching.occurrence,
      wasAmbiguous: true,
    };
  }

  if (options.disambiguation) {
    const chosen =
      options.disambiguation === "earlier" ? candidates[0]! : candidates[candidates.length - 1]!;
    const utc = new Date(chosen.utcIso);
    return {
      ok: true,
      utc,
      utcIso: chosen.utcIso,
      offsetMinutes: chosen.offsetMinutes,
      offsetLabel: chosen.offsetLabel,
      resolvedOccurrence: chosen.occurrence,
      wasAmbiguous: true,
    };
  }

  return {
    ok: false,
    reason: "ambiguous_local_time",
    message: `The local time ${localDate.trim()} ${localTime.trim()} occurs twice in ${timeZone} due to a daylight saving time fallback. Choose whether you mean the earlier or later occurrence.`,
    candidates,
  };
}

/**
 * Formats a UTC instant into local `{ localDate, localTime }` strings in `timeZone`
 * suitable for populating `<input type="date">` and `<input type="time">`.
 */
export function formatUtcToLocalInputs(
  utc: Date | string,
  timeZone: string,
): { localDate: string; localTime: string; offsetMinutes: number; offsetLabel: string } {
  const date = typeof utc === "string" ? new Date(utc) : utc;
  const safeTz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
  const parts = extractLocalWallParts(date.getTime(), safeTz);
  const localDate = `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const localTime = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  const offsetMinutes = Math.round((wallPartsToPseudoUtcMs(parts) - date.getTime()) / 60_000);
  return {
    localDate,
    localTime,
    offsetMinutes,
    offsetLabel: formatUtcOffsetLabel(offsetMinutes),
  };
}

/**
 * Validates that a resolved reminder instant is strictly in the future relative to
 * authoritative `nowUtc` and within the supported maximum scheduling horizon.
 */
export function validateReminderBounds(
  dueAt: Date,
  nowUtc: Date,
): { valid: true } | { valid: false; reason: "in_past" | "too_far"; message: string } {
  const dueMs = dueAt.getTime();
  const nowMs = nowUtc.getTime();
  if (!Number.isFinite(dueMs)) {
    return { valid: false, reason: "in_past", message: "Reminder time is invalid." };
  }
  if (dueMs <= nowMs) {
    return {
      valid: false,
      reason: "in_past",
      message: "Reminder time must be in the future.",
    };
  }
  const maxUtc = Date.UTC(
    nowUtc.getUTCFullYear() + REMINDER_LIMITS.MAX_HORIZON_YEARS,
    nowUtc.getUTCMonth(),
    nowUtc.getUTCDate(),
    nowUtc.getUTCHours(),
    nowUtc.getUTCMinutes(),
    nowUtc.getUTCSeconds(),
  );
  if (dueMs > maxUtc) {
    return {
      valid: false,
      reason: "too_far",
      message: `Reminder time must be within ${REMINDER_LIMITS.MAX_HORIZON_YEARS} years from now.`,
    };
  }
  return { valid: true };
}

/**
 * Computes the next calendar date (`YYYY-MM-DD`) in `timeZone` relative to `nowUtc`,
 * adding `daysToAdd` local calendar days (never assuming every day is 24 hours).
 */
export function addLocalCalendarDays(baseLocalDate: string, daysToAdd: number): string {
  const parts = parseLocalDateParts(baseLocalDate);
  if (!parts) throw new Error("Invalid calendar date.");
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + daysToAdd));
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Computes the authoritative UTC instant for a snooze preset (`15m`, `1h`, `tomorrow`).
 * Duration-based presets use elapsed UTC milliseconds; `tomorrow` uses the next local
 * calendar day at `09:00` in the user's validated IANA timezone.
 */
export function computeSnoozePreset(
  mode: "15m" | "1h" | "tomorrow",
  nowUtc: Date,
  timeZone: string,
  options: ResolveLocalDateTimeOptions = {},
): LocalDateTimeResolution {
  if (mode === "15m" || mode === "1h") {
    const safeTz = isValidIanaTimezone(timeZone) ? timeZone : "UTC";
    const addMs = mode === "15m" ? 15 * 60_000 : 60 * 60_000;
    // Truncate to whole seconds cleanly so stored timestamptz(3) stays predictable.
    const utcMs = Math.ceil((nowUtc.getTime() + addMs) / 1000) * 1000;
    const utc = new Date(utcMs);
    const parts = extractLocalWallParts(utcMs, safeTz);
    const offsetMinutes = Math.round((wallPartsToPseudoUtcMs(parts) - utcMs) / 60_000);
    return {
      ok: true,
      utc,
      utcIso: utc.toISOString(),
      offsetMinutes,
      offsetLabel: formatUtcOffsetLabel(offsetMinutes),
      resolvedOccurrence: null,
      wasAmbiguous: false,
    };
  }

  if (!isValidIanaTimezone(timeZone)) {
    return {
      ok: false,
      reason: "invalid_timezone",
      message: "Timezone must be a valid IANA timezone identifier.",
    };
  }
  const todayLocal = formatUtcToLocalInputs(nowUtc, timeZone).localDate;
  const tomorrowDate = addLocalCalendarDays(todayLocal, 1);
  const tomorrowTime = `${String(REMINDER_LIMITS.DEFAULT_TOMORROW_HOUR).padStart(2, "0")}:${String(REMINDER_LIMITS.DEFAULT_TOMORROW_MINUTE).padStart(2, "0")}`;
  return resolveLocalDateTimeToUtc(tomorrowDate, tomorrowTime, timeZone, options);
}

/**
 * Derives whether a reminder is currently overdue relative to authoritative `nowUtc`.
 * An overdue reminder is a `scheduled` reminder whose due instant has been reached or passed.
 */
export function isReminderOverdue(
  status: ReminderStatus,
  dueAt: Date | string,
  nowUtc: Date = new Date(),
): boolean {
  if (status !== "scheduled") return false;
  const dueMs = typeof dueAt === "string" ? new Date(dueAt).getTime() : dueAt.getTime();
  return Number.isFinite(dueMs) && dueMs <= nowUtc.getTime();
}

export function isReminderTerminal(status: ReminderStatus): boolean {
  return status === "completed" || status === "cancelled";
}

/**
 * Resolves the authoritative confirmed YYYY-MM-DD date from an AI deadline candidate
 * and its owner review entry.
 *
 * Security invariant:
 * - Only `"accepted"` or `"corrected"` reviews are eligible.
 * - For `"corrected"`, returns `review.correctedDateIso ?? null` and NEVER falls back
 *   to the original AI `dateIso` when the owner explicitly cleared the date.
 */
export function getEligibleAiDeadlineDate(candidate: {
  dateIso: string | null;
  reviewStatus: "pending" | "accepted" | "rejected" | "corrected";
  correctedDateIso: string | null;
}): { eligible: boolean; confirmedDateIso: string | null } {
  if (candidate.reviewStatus === "accepted") {
    return { eligible: true, confirmedDateIso: candidate.dateIso };
  }
  if (candidate.reviewStatus === "corrected") {
    return { eligible: true, confirmedDateIso: candidate.correctedDateIso ?? null };
  }
  return { eligible: false, confirmedDateIso: null };
}
