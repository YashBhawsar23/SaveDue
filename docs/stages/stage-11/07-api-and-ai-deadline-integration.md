# Stage 11 — API and AI Deadline Integration

## Endpoints (`apps/api/src/reminders-routes.ts`)

All endpoints enforce `requireVerifiedAuth`, `Cache-Control: no-store`, rate limiting, and non-disclosing `404` on unknown/foreign IDs. Mutations enforce `enforceOriginCheck`.

- `GET /api/reminders?view=upcoming|overdue&limit=25&cursor=...`
- `GET /api/resources/:resourceId/reminder`
- `POST /api/resources/:resourceId/reminder` (manual or AI-provenance-validated)
- `PATCH /api/resources/:resourceId/reminder` (reschedule with `expectedVersion`)
- `POST /api/resources/:resourceId/reminder/snooze` (`15m`, `1h`, `tomorrow`, `custom`)
- `POST /api/resources/:resourceId/reminder/complete`
- `POST /api/resources/:resourceId/reminder/cancel`
- Extended `POST /api/resources` (optional `reminder`), `PATCH /api/resources/:resourceId` (optional `progressStatus`), and `GET /api/resources?sort=reminder-asc`.

## AI Deadline-to-Reminder Workflow

- Zero reminders are ever created automatically by AI output, enrichment completion, consent enablement, or deadline acceptance/correction.
- Only `accepted` or `corrected` deadline candidates expose the explicit **Schedule reminder** action in `EnrichmentPanel.tsx`.
- Prefills only the confirmed date (`correctedDateIso` for `corrected`, never falling back to the original AI `dateIso` when cleared!). User explicitly picks date (if missing/cleared), time, and clicks **Save reminder**.
- Server independently verifies inside the owner+resource lock:
  1. `resource_extractions.generation === aiProvenance.extractionGeneration`
  2. `resource_enrichments.enrichment_id === aiProvenance.enrichmentId` and `enrichment_status === 'completed'`
  3. Review decision is `accepted` or `corrected` (rejects `pending` / `rejected` with `422 INVALID_AI_PROVENANCE`)
  4. Authoritative decision and confirmed date match `expectedDecision` / `expectedDateIso` (rejects stale editor with `409 STALE_AI_DEADLINE`)
- Saved reminders store a provenance snapshot and remain completely independent of later re-enrichment, AI consent withdrawal, or provider unavailability.
