# Stage 10 — Frontend and Suggestion Workflow

## 1. Account Opt-In Controls

- **Component:** `apps/web/src/components/account/AiPreferencesCard.tsx` (integrated into `apps/web/src/pages/AccountPages.tsx`).
- Displays server AI availability honestly (`serverAiAvailable`) and defaults user consent to **off** (`aiEnrichmentEnabled = false`).
- Clearly discloses that when enabled, **only extracted public webpage metadata and excerpt** (never private notes, email, or account identifiers) are processed.
- Toggling off invokes `PATCH /api/ai/preferences` and surfaces how many queued pending enrichment jobs were cancelled.

## 2. Resource Detail Enrichment Panel

- **Component:** `apps/web/src/components/resources/EnrichmentPanel.tsx` (integrated into `apps/web/src/pages/ResourceDetailPage.tsx`).
- **API Client:** `apps/web/src/lib/enrichment-api.ts`; `"/api/ai"` added to `PROTECTED_API_PREFIXES` in `apps/web/src/api.ts` so logout/account-switch clears protected caches.
- **Visual distinction (`FR-RESOURCE-010`, `FR-AI-005`):**
  - Renders inside a visually distinct **dashed-border panel** clearly separated from user-authored title, description, notes, categories, and tags.
  - Displays provenance metadata (provider, model, prompt/schema version) when available.
  - Explicitly renders a **`Synthetic test output`** badge whenever `isSynthetic === true` (e.g. `test-deterministic` in dev/test).
- **Local organisation matching:** Category and tag suggestions are matched **locally** against the user's existing categories/tags (never sent to the AI provider), showing whether each suggestion matches an existing item or would create a new one.
- **Explicit suggestion review workflow:**
  - Users can **accept**, **reject**, or **review/correct** suggestions individually.
  - Acceptance uses a **snapshot-bound `ConfirmDialog`** keyed to `{ resourceId, enrichmentId, version, sessionGeneration }` so stale clicks after an edit, refetch, resource navigation, or account switch cannot overwrite newer state. Dialog state is derived cleanly without `useEffect` `setState`.
  - Backend enforces optimistic concurrency (`expectedEnrichmentId` + `expectedVersion`, returning `409` on conflict).
- **Deadline candidate review (`FR-AI-008` suggestion-only):**
  - Displays candidate label, normalized ISO date (when unambiguous), raw text, precision, time/timezone if present, verbatim supporting evidence excerpt, and expired indicator.
  - Explicitly states that confirming/reviewing a deadline candidate **does not create an automatic reminder** (scheduled reminders arrive in Stage 11).
- **Accessibility & Safety:**
  - Plain-text rendering only (zero raw HTML/markdown injection).
  - Full keyboard accessibility, clear button labels, status live region cues, and desktop/mobile responsiveness verified via Playwright + axe-core (`tests/e2e/stage10.spec.ts`).
