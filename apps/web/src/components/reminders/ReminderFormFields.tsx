import {
  addLocalCalendarDays,
  formatUtcToLocalInputs,
  resolveLocalDateTimeToUtc,
} from "@saved-resources/shared/reminders";
import { useMemo } from "react";
import { formatTimestamp } from "../../lib/resources-api.js";
import { Alert } from "../ui/Alert.js";
import { Button } from "../ui/Button.js";
import { FormField, TextInput } from "../ui/Field.js";
import {
  createEmptyReminderDraft,
  isDraftTimezoneMismatch,
  rebindReminderDraftTimezone,
  type ReminderDraftState,
} from "./reminder-form-utils.js";

export function ReminderFormFields({
  idPrefix,
  draft,
  accountTimezone,
  onChange,
  disabled = false,
  error,
  showClear = false,
  showPresets = true,
  lockedDateHint,
}: {
  idPrefix: string;
  draft: ReminderDraftState;
  accountTimezone: string;
  onChange: (next: ReminderDraftState) => void;
  disabled?: boolean;
  error?: string | null;
  showClear?: boolean;
  showPresets?: boolean;
  lockedDateHint?: string | null;
}) {
  const hasEnteredSchedule = Boolean(draft.localDate.trim() || draft.localTime.trim());
  const tzMismatch = isDraftTimezoneMismatch(draft, accountTimezone);
  const previewTimezone = draft.expectedTimezone;

  const preview = useMemo(() => {
    const d = draft.localDate.trim();
    const t = draft.localTime.trim();
    if (!d || !t) return null;
    return resolveLocalDateTimeToUtc(d, t, previewTimezone, {
      ...(draft.disambiguation ? { disambiguation: draft.disambiguation } : {}),
      ...(draft.expectedOffsetMinutes !== null
        ? { expectedOffsetMinutes: draft.expectedOffsetMinutes }
        : {}),
    });
  }, [
    draft.localDate,
    draft.localTime,
    draft.disambiguation,
    draft.expectedOffsetMinutes,
    previewTimezone,
  ]);

  const applyLocalPreset = (daysAhead: number, time: string) => {
    const todayLocal = formatUtcToLocalInputs(new Date(), accountTimezone).localDate;
    onChange({
      localDate: addLocalCalendarDays(todayLocal, daysAhead),
      localTime: time,
      disambiguation: null,
      expectedOffsetMinutes: null,
      expectedTimezone: accountTimezone,
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
        <span>
          Draft timezone: <strong className="text-ink">{previewTimezone}</strong>
          {tzMismatch ? (
            <span className="ml-1 text-warning"> (account is now {accountTimezone})</span>
          ) : null}
        </span>
        {showClear && (draft.localDate || draft.localTime || tzMismatch) ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(createEmptyReminderDraft(accountTimezone))}
            className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover disabled:opacity-50"
          >
            Clear reminder
          </button>
        ) : null}
      </div>

      {tzMismatch ? (
        <Alert tone="warning" title="Account timezone changed">
          <p className="text-xs">
            {hasEnteredSchedule
              ? `This draft was entered for ${draft.expectedTimezone}, but your account timezone is now ${accountTimezone}. Review this schedule and confirm the timezone before saving.`
              : `Your account timezone changed from ${draft.expectedTimezone} to ${accountTimezone}. Switch to ${accountTimezone} before entering a reminder.`}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() => onChange(rebindReminderDraftTimezone(draft, accountTimezone))}
            >
              Use {accountTimezone} and review
            </Button>
          </div>
        </Alert>
      ) : null}

      {showPresets ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick reminder presets">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => applyLocalPreset(1, "09:00")}
          >
            Tomorrow 09:00
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => applyLocalPreset(3, "09:00")}
          >
            In 3 days 09:00
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => applyLocalPreset(7, "09:00")}
          >
            Next week 09:00
          </Button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          id={`${idPrefix}-date`}
          label="Date"
          {...(lockedDateHint ? { hint: lockedDateHint } : {})}
        >
          {(aria) => (
            <TextInput
              {...aria}
              type="date"
              disabled={disabled}
              value={draft.localDate}
              onChange={(e) =>
                onChange({
                  ...draft,
                  localDate: e.target.value,
                  disambiguation: null,
                  expectedOffsetMinutes: null,
                })
              }
            />
          )}
        </FormField>

        <FormField id={`${idPrefix}-time`} label="Time (24-hour)">
          {(aria) => (
            <TextInput
              {...aria}
              type="time"
              disabled={disabled}
              value={draft.localTime}
              onChange={(e) =>
                onChange({
                  ...draft,
                  localTime: e.target.value,
                  disambiguation: null,
                  expectedOffsetMinutes: null,
                })
              }
            />
          )}
        </FormField>
      </div>

      {preview && !preview.ok && preview.reason === "ambiguous_local_time" && preview.candidates ? (
        <Alert tone="warning" title="Choose which occurrence to use">
          <p className="text-xs">{preview.message}</p>
          <fieldset className="mt-2 space-y-1.5">
            <legend className="sr-only">DST repeated time occurrence</legend>
            {preview.candidates.map((cand) => {
              const selected =
                draft.disambiguation === cand.occurrence &&
                draft.expectedOffsetMinutes === cand.offsetMinutes;
              return (
                <label
                  key={`${cand.occurrence}-${cand.offsetMinutes}`}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-xs text-ink"
                >
                  <input
                    type="radio"
                    name={`${idPrefix}-disambiguation`}
                    checked={selected}
                    disabled={disabled}
                    onChange={() =>
                      onChange({
                        ...draft,
                        disambiguation: cand.occurrence,
                        expectedOffsetMinutes: cand.offsetMinutes,
                      })
                    }
                  />
                  <span>
                    <strong className="capitalize">{cand.occurrence}</strong> ({cand.offsetLabel}) —
                    UTC {formatTimestamp(cand.utcIso, "UTC")}
                  </span>
                </label>
              );
            })}
          </fieldset>
        </Alert>
      ) : null}

      {preview && !preview.ok && preview.reason === "nonexistent_local_time" ? (
        <Alert tone="error">
          <p className="text-xs">{preview.message}</p>
        </Alert>
      ) : null}

      {preview && preview.ok ? (
        <p className="text-xs text-ink-muted">
          {tzMismatch ? "Preview in original draft timezone: " : "Scheduled for "}
          <span className="font-medium text-ink">
            {formatTimestamp(preview.utcIso, previewTimezone)}
          </span>{" "}
          ({preview.offsetLabel} · UTC {preview.utcIso.replace(".000Z", "Z")})
        </p>
      ) : null}

      {error ? (
        <Alert tone="error">
          <p className="text-xs">{error}</p>
        </Alert>
      ) : null}
    </div>
  );
}
