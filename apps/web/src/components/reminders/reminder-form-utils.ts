import {
  resolveLocalDateTimeToUtc,
  type AmbiguousTimeCandidate,
  type ReminderDisambiguation,
} from "@saved-resources/shared/reminders";

export interface ReminderDraftState {
  localDate: string;
  localTime: string;
  disambiguation: ReminderDisambiguation | null;
  expectedOffsetMinutes: number | null;
  expectedTimezone: string;
}

export function createEmptyReminderDraft(accountTimezone: string): ReminderDraftState {
  return {
    localDate: "",
    localTime: "",
    disambiguation: null,
    expectedOffsetMinutes: null,
    expectedTimezone: accountTimezone,
  };
}

/**
 * Explicitly rebinds a draft to a newly reviewed account timezone while
 * clearing any DST occurrence or UTC offset choices made under the old timezone.
 */
export function rebindReminderDraftTimezone(
  draft: ReminderDraftState,
  newAccountTimezone: string,
): ReminderDraftState {
  return {
    ...draft,
    expectedTimezone: newAccountTimezone,
    disambiguation: null,
    expectedOffsetMinutes: null,
  };
}

export function isDraftTimezoneMismatch(
  draft: ReminderDraftState,
  accountTimezone: string,
): boolean {
  return draft.expectedTimezone !== accountTimezone;
}

export function validateReminderDraftForSubmit(
  draft: ReminderDraftState,
  accountTimezone: string,
):
  | {
      ok: true;
      payload: {
        localDate: string;
        localTime: string;
        expectedTimezone: string;
        disambiguation?: ReminderDisambiguation;
        expectedOffsetMinutes?: number;
      };
    }
  | {
      ok: false;
      reason: "missing_fields" | "timezone_changed" | "invalid_schedule" | "in_past";
      message: string;
      candidates?: AmbiguousTimeCandidate[];
    } {
  const localDate = draft.localDate.trim();
  const localTime = draft.localTime.trim();
  if (!localDate || !localTime) {
    return {
      ok: false,
      reason: "missing_fields",
      message: "Choose both a date and a time for your reminder.",
    };
  }
  if (isDraftTimezoneMismatch(draft, accountTimezone)) {
    return {
      ok: false,
      reason: "timezone_changed",
      message: `Your account timezone changed from ${draft.expectedTimezone} to ${accountTimezone}. Review and update the timezone on this schedule before saving.`,
    };
  }
  const reviewedTimezone = draft.expectedTimezone;
  const res = resolveLocalDateTimeToUtc(localDate, localTime, reviewedTimezone, {
    ...(draft.disambiguation ? { disambiguation: draft.disambiguation } : {}),
    ...(draft.expectedOffsetMinutes !== null
      ? { expectedOffsetMinutes: draft.expectedOffsetMinutes }
      : {}),
  });
  if (!res.ok) {
    return {
      ok: false,
      reason: "invalid_schedule",
      message: res.message,
      ...(res.candidates ? { candidates: res.candidates } : {}),
    };
  }
  if (res.utc.getTime() <= Date.now()) {
    return {
      ok: false,
      reason: "in_past",
      message: "Reminder time must be in the future.",
    };
  }
  return {
    ok: true,
    payload: {
      localDate,
      localTime,
      expectedTimezone: reviewedTimezone,
      ...(draft.disambiguation ? { disambiguation: draft.disambiguation } : {}),
      ...(draft.expectedOffsetMinutes !== null
        ? { expectedOffsetMinutes: draft.expectedOffsetMinutes }
        : {}),
    },
  };
}
