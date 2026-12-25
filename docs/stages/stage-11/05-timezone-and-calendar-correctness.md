# Stage 11 — Timezone and Calendar Correctness

- **Implementation:** `packages/shared/src/reminders.ts` (zero external date library dependencies; native `Intl.DateTimeFormat` with `hourCycle: "h23"`).
- **Storage:** PostgreSQL `timestamptz(3)` absolute UTC instants + `scheduled_timezone` IANA provenance.
- **No implicit timezone reliance:** Never uses server local timezone, database session timezone, or `Date.parse()` on timezone-less strings.

## Conversion Algorithm

1. Validate `localDate` (`YYYY-MM-DD`, real Gregorian date, years `1970`–`2100`), `localTime` (`HH:mm`, `00:00`–`23:59`), and `timeZone` (`isValidIanaTimezone`).
2. Sample exact UTC offsets across `[targetPseudoUtc - 26h, +26h]` in 30-minute increments (covers fractional offsets like `Asia/Kolkata` +05:30, `Asia/Kathmandu` +05:45, `Pacific/Chatham` +12:45/+13:45, and 30-minute DST zones like `Australia/Lord_Howe`).
3. Compute `candidateUtc = targetPseudoUtc - offsetMs` for every distinct offset and verify exact round-trip wall-clock match.
4. **0 matches:** Nonexistent spring-forward wall-clock time → rejected with `422 NONEXISTENT_LOCAL_TIME` (never silently shifted).
5. **>1 matches:** Ambiguous fall-back repeated wall-clock time → returns both exact occurrences (`earlier` / `later` with offset labels and UTC timestamps) and rejects with `422 AMBIGUOUS_LOCAL_TIME` until the user explicitly chooses an occurrence / offset. Disagreement between `disambiguation` and `expectedOffsetMinutes` fails with `422 OFFSET_MISMATCH`.
6. **Stale account timezone guard (hardened in Stage 11-R):** Wall-clock scheduling and `tomorrow`/`custom` snooze requests **require** `expectedTimezone`; if the user changed their account timezone while the editor was open, the server returns `409 TIMEZONE_CHANGED`. On the client, drafts stay anchored to their original `expectedTimezone` and preview strictly in it—never silently substituting the live account timezone—until the user explicitly clicks `"Use <tz> and review"`, which also clears prior DST occurrence/offset choices. `updateUserTimezone()` acquires the canonical `app.users` row lock before updating `app.user_preferences`. Existing reminders retain their stored UTC instant unchanged and display in the user's current timezone alongside original scheduling provenance.
7. **Authoritative clock & bounds (hardened in Stage 11-R):** Scheduling validation and relative snooze calculations read `date_trunc('milliseconds', clock_timestamp())` **after** acquiring row locks rather than transaction-start `now()`, preventing stale clock drift under contention. New schedules and reschedules must be strictly `> nowUtc` and `<= nowUtc + 10 years`. Existing reminders naturally become overdue without row mutation.

## Snooze Semantics

- `15m` / `1h`: elapsed UTC milliseconds from post-lock `clock_timestamp()`; strictly timezone-independent (rejects `expectedTimezone`, `disambiguation`, and `expectedOffsetMinutes`) and preserves original `scheduled_timezone` provenance.
- `tomorrow`: next local calendar day (`addLocalCalendarDays`) at `09:00` in the user's validated IANA timezone (requires matching `expectedTimezone`; DST-safe — never assumes 24 hours).
- `custom`: full local date/time/timezone/DST validation (requires matching `expectedTimezone`).
