# 07 — Frontend and Manual Fallback

## Minimal UI Additions

- **`ResourceDetailPage.tsx`:**
  - Dedicated **"Extracted from page"** panel separated visually and semantically from user-authored fields.
  - Accessible status badge (`role="status"`, `aria-live="polite"`): `Not extracted`, `Queued`, `Processing`, `Extracted`, `Limited`, `Failed`.
  - Plain-text rendering of machine-extracted title, description, source, language, word count, extraction timestamp, and collapsible readable text (`Show extracted text` / `Hide extracted text`). Zero `dangerouslySetInnerHTML`, zero auto-loaded external images.
  - Sanitized error messages with clear manual-fallback guidance.
  - **"Extract details"** / **"Retry extraction"** action (shown only when `canRequestExtraction === true`).
  - **Query-parameter privacy confirmation modal** (`ConfirmDialog`) explaining risks of URLs containing query parameters before sending `{ allowQueryParams: true }`.
  - **Bounded smart polling:** Polls only the active detail view every `3s` while `status` is `queued` or `processing`, stopping immediately on terminal state, unmount, account switch, error, or after `20` polls (`60s`), exposing a manual **"Check status"** button thereafter. State is keyed by `${sessionGeneration}:${resourceId}` (zero synchronous `setState` in effects).
- **`LibraryPage.tsx`:**
  - Compact extraction status badge shown only when `status !== "not_requested"` (`Queued`, `Extracting`, `Extracted`, `Limited`, `Extraction failed`).
  - Zero per-row background polling in the library list.
- **`response-guards.ts` & `resources-api.ts`:**
  - Strict runtime type guards (`isExtractionSummary`, `isExtractionDetail`) validating all API responses.
  - Zero server-only library leakage into `apps/web/dist/assets/*.js`.
