# Stage 11 — Frontend and Accessibility

## UI Components & Routes

- **`/app/reminders` (`RemindersPage.tsx`):** Accessible `Upcoming` / `Overdue` tablist, paginated reminder cards showing resource title/link, due time in account timezone (+ original scheduling timezone note when different), status badge, confirmed-deadline provenance badge, snooze (`15m`, `1h`, `Tomorrow 09:00`), reschedule modal, complete, cancel confirmation dialog, and empty/loading/error/retry states.
- **`ReminderFormFields.tsx`:** Reusable timezone-aware local date/time editor displaying governing account timezone, quick local presets (`Tomorrow 09:00`, `In 3 days 09:00`, `Next week 09:00`), live UTC/local preview, inline nonexistent DST error alert, and explicit radio group for ambiguous repeated fall-back occurrences.
- **`SaveResourcePage.tsx`:** Optional collapsible **Set an optional revisit reminder** section.
- **`ResourceDetailPage.tsx` + `ResourceReminderCard.tsx`:** Displays active reminder controls alongside `Mark reviewed`, `Mark completed`, and `Mark unreviewed` resource progress actions.
- **`EnrichmentPanel.tsx`:** Adds explicit **Schedule reminder** action for eligible `accepted` / `corrected` deadline candidates using a snapshot-bound modal invalidated immediately on resource/enrichment/session change.
- **`LibraryPage.tsx`:** Displays active reminder / overdue and progress badges; `SearchFilterBar` exposes `Upcoming reminder` sort (`sort=reminder-asc`) without altering default `newest` sort.
- **`AppShell.tsx`:** Adds **Reminders** navigation item (`/app/reminders`).

## Session Isolation & Accessibility

- Added `/api/reminders` to `PROTECTED_API_PREFIXES` in `apps/web/src/api.ts` so every request carries session-context headers and rejects stale cross-session responses.
- Query keys scoped strictly by `userId` (`queryKeys.reminders(userId)`).
- Preserves WCAG 2.2 AA contrast, focus indicators, semantic `<fieldset>`/`<legend>` radio groups, `role="tablist"`/`role="tab"`, modal focus trapping, and mobile responsiveness (`390×844` verified in Playwright + axe).
