# Stage 06-R — Independent Review Remediation

## Overview

Stage 06-R resolves all seven findings (`FIX-S6R-01` through `FIX-S6R-07`) identified during independent source-code and documentation review of `F:\saved-resources-stage-06-review.zip`, preserving the approved architecture, migrations `0001`–`0005`, `NFR-COST-001` (₹0/month), and existing tests.

---

## Finding-by-Finding Summary

### FIX-S6R-01 — Authenticated session and state isolation (High)

- **Root cause:** `UserQueryProvider` keyed disposable clients by `userId` alone (missing same-user logout→login session generations); no cross-tab session-change signal or server-side expected-context consistency check existed; toasts and dirty-navigation confirmations were not cleared synchronously on session transitions; sign-out unconditionally presented local navigation as logout success even on network failures.
- **Changed files:**
  - `packages/shared/src/constants.ts`, `packages/shared/src/index.ts`, `packages/shared/src/resources.ts`
  - `apps/api/src/app.ts`
  - `apps/web/src/api.ts`, `apps/web/src/auth-hooks.ts`, `apps/web/src/auth-context.tsx`
  - `apps/web/src/lib/query-client.tsx`, `apps/web/src/lib/query-utils.ts`, `apps/web/src/lib/data-hooks.ts`
  - `apps/web/src/components/ui/Toast.tsx`, `apps/web/src/components/ui/toast-hooks.ts`
  - `apps/web/src/components/layout/AppShell.tsx`, `apps/web/src/App.tsx`
  - `apps/web/src/pages/PublicPages.tsx`, `apps/web/src/pages/AccountPages.tsx`, `apps/web/src/pages/LibraryPage.tsx`, `apps/web/src/pages/SaveResourcePage.tsx`, `apps/web/src/pages/ResourceDetailPage.tsx`, `apps/web/src/pages/EditResourcePage.tsx`, `apps/web/src/pages/DictionaryPages.tsx`
- **Corrective implementation:**
  - Added monotonic `sessionGeneration` and `isCurrentSession(generation, userId?, sessionId?)` in `AuthProvider`; keyed `UserQueryProvider` by `${userId}:${sessionId}:${sessionGeneration}` so even same-user logout→login disposes of the old `QueryClient`.
  - Added `SessionBoundary` in `App.tsx` calling `clearAll()` on `ToastProvider` and `clearPending()` on `DirtyGuardProvider` synchronously on every session transition.
  - Added `BroadcastChannel("savedue-auth-events")` carrying only non-sensitive `{ type, at }` signals plus bounded focus/visibility revalidation (5s cooldown, zero polling).
  - Added optional non-secret `x-sr-expected-user-id` and `x-sr-expected-session-id` headers attached by the browser on protected API routes. Server `requireVerifiedAuth` verifies cookies/expiry/email-verification first and rejects mismatches with HTTP `409 SESSION_CONTEXT_MISMATCH` **before** private reads, writes, or renewal cookies (headers never grant auth/authz). Also added `"SESSION_CONTEXT_MISMATCH"` to `resourceConflictResponseSchema` after our new integration test caught Fastify's serializer rejecting it with `500` on `POST /api/resources`.
  - Updated `signOut()` to return `{ outcome: "confirmed" | "already_invalid" | "failed" }`, clearing local protected state while honestly disclosing unconfirmed server sign-out on `SignInPage` with a `"Retry sign-out"` action.
- **Regression tests:** `apps/web/src/stage06r.test.tsx` (5 tests), `apps/api/src/session-context.integration.test.ts` (real PostgreSQL), and real multi-tab same-context `BroadcastChannel` isolation check in `tests/e2e/stage06.spec.ts`.

### FIX-S6R-02 — Preserve user drafts during version conflicts (Medium)

- **Root cause:** `EditResourcePage.handleReloadLatest()` overwrote local form state with the server response on conflict.
- **Changed files:** `apps/web/src/pages/EditResourcePage.tsx`
- **Corrective implementation:** Preserves original `snapshot`, refetched `latestServer`, and full unsaved draft. Classifies fields into server-only (auto-preserved), draft-only (preserved), and conflicting (explicit per-field radio choice required before `"Apply resolved changes"` enables). Handles `503` fetch failure and `404` deleted-elsewhere without losing draft text. Supports explicit `"Discard draft & keep server"` and re-enters conflict recovery cleanly on a second `409`.
- **Regression tests:** `apps/web/src/stage06r.test.tsx` (concurrent title conflict + new note + unrelated server description + failed fetch + explicit resolution + resubmission with `expectedVersion: 2`) and updated `tests/e2e/stage06.spec.ts` (`15-conflict-resolution-desktop.png`).

### FIX-S6R-03 — Dialog and mobile navigation accessibility (Medium)

- **Root cause:** `Modal` focus effect depended on unstable callback identity, did not make background DOM genuinely inert, lacked a nested modal stack, and allowed full-height overflow on short `320×568` screens; mobile drawer did not mark background regions inert or auto-close on resize to desktop.
- **Changed files:** `apps/web/src/components/ui/Modal.tsx`, `apps/web/src/components/layout/AppShell.tsx`
- **Corrective implementation:** Portals `Modal` to `document.body`, keeps a module-level modal stack, marks `#root` `inert` while open, stores `onClose`/`dismissible`/`initialFocusRef` in refs so typing/rerenders never steal focus, prefers body controls over header close button (destructive dialogs still focus `Cancel`), pins header/footer with scrollable body (`max-h-[calc(100dvh-2rem)]`), ignores `Escape`/backdrop while `busy`, and safely restores opener focus only when connected and enabled. `AppShell` marks `<aside>`/`<header>`/`<main>` `inert` when the drawer is open and closes automatically on `matchMedia("(min-width: 1024px)")` transitions.
- **Regression tests:** `apps/web/src/stage06r.test.tsx`, `tests/e2e/stage06.spec.ts` (open drawer, destructive confirm, and `320×568` bulk dialog axe scans + Escape + opener restoration + resize auto-close).

### FIX-S6R-04 — Shared validation and original URL handling (Medium)

- **Root cause:** `SaveResourcePage` and `EditResourcePage` duplicated `TITLE_MAX = 300` and `DESCRIPTION_MAX = 2000` (backend allows `5000`), and submitted/displayed `normalisedUrl` instead of preserving validated `originalUrl`.
- **Changed files:** `apps/web/src/pages/SaveResourcePage.tsx`, `apps/web/src/pages/EditResourcePage.tsx`
- **Corrective implementation:** Replaced duplicated limits with shared `RESOURCE_TITLE_MAX_LENGTH`, `RESOURCE_DESCRIPTION_MAX_LENGTH`, and `validateOptionalResourceText`. Forms now submit `urlCheck.originalUrl` and edit forms initialise/compare against `originalUrl`. Field-level errors bind via `aria-invalid` and `aria-describedby`.
- **Regression tests:** `apps/web/src/stage06r.test.tsx` (`5001` rejected, `5000` accepted, mixed-case `originalUrl` preserved verbatim).

### FIX-S6R-05 — Route safety and unsaved navigation (Medium)

- **Root cause:** `decodeURIComponent()` on malformed dynamic path segments could throw; `popstate` cleared dirty state unconditionally; `beforeunload` stayed attached permanently; `RouterProvider` mount `replaceState` overwrote `ResetPasswordPage`'s scrubbed URL (caught by `auth.spec.ts` during verification!).
- **Changed files:** `apps/web/src/App.tsx`, `apps/web/src/router.tsx`, `apps/web/src/lib/dirty-guard.tsx`, `apps/web/src/lib/dirty-guard-hooks.ts`
- **Corrective implementation:** Added `safeDecodePathSegment()` returning `null` on `URIError` so malformed paths render safe Not Found with zero API calls. Stamped history entries with `__srIdx` (reading live `window.location` so token scrubbing is preserved!) and reverted `popstate` cleanly while prompting on dirty drafts. Attached `beforeunload` strictly while `dirtyActive === true`. Cleared pending navigation callbacks automatically on session transitions.
- **Regression tests:** `apps/web/src/stage06r.test.tsx` (`/app/resources/%E0%A4%A`), `auth.spec.ts` (`/reset-password` token scrub verified).

### FIX-S6R-06 — API reliability, dictionary consistency and mutation safeguards (Medium)

- **Root cause:** `requestJson` cast parsed JSON without runtime checks; dictionary rename conflicts left stale `expectedVersion`; off-page assigned categories/tags lacked targeted lookups; bulk dialogs did not snapshot targets at open time; double-click ref guards were missing; mobile Library rendered a duplicate `Save link` CTA due to Tailwind `inline-flex` specificity overriding `hidden`.
- **Changed files:** `apps/web/src/lib/response-guards.ts`, `apps/web/src/api.ts`, `apps/web/src/lib/resources-api.ts`, `apps/web/src/lib/organisation-api.ts`, `apps/web/src/lib/data-hooks.ts`, `apps/web/src/components/resources/ResourceFormFields.tsx`, `apps/web/src/pages/DictionaryPages.tsx`, `apps/web/src/pages/LibraryPage.tsx`, `apps/web/src/pages/ResourceDetailPage.tsx`
- **Corrective implementation:** Added zero-dep runtime shape guards for all Stage 04–05 responses (`INVALID_RESPONSE` / `READ_ERROR`), distinguished `DUPLICATE_NAME`, `VERSION_CONFLICT`, `QUOTA_EXCEEDED`, `TAG_LIMIT`, and `NOT_FOUND`, refreshed latest `expectedVersion` on dictionary rename conflict while keeping user input, added bounded `useMissingDictionaryEntries` lookup for selected/assigned IDs beyond page 1 (zero N+1 on Library), snapshotted bulk `{ resourceId, expectedVersion }[]` at dialog open, added synchronous ref guards against double-submissions, wrapped mobile desktop-only `Save link` in `hidden lg:block`, hid routine `v1` label on Edit/Detail, and added `break-words` / viewport-safe widths to `Toast`.
- **Regression tests:** `apps/web/src/stage06r.test.tsx` (malformed JSON, invalid shape, `204` handling, dictionary `VERSION_CONFLICT` retry with refreshed `expectedVersion: 2`, targeted off-page tag lookup).

### FIX-S6R-07 — Complete testing and exact 65-row traceability (Medium)

- **Root cause:** Previous `08-requirements-traceability.md` grouped `S6-01`–`S6-65` instead of mapping each original criterion individually.
- **Corrective implementation:** Replaced `08-requirements-traceability.md` with exactly 65 individual rows matching the original Stage 06 prompt verbatim, with honest statuses and exact counts.

---

## Remaining Limitations

- Remote GitHub Actions Linux CI (`S6-65`) remains `NOT VERIFIED` until commit/push is authorised.
- Browser-native `beforeunload` dialogs cannot be custom-styled and do not guarantee firing on forced browser termination or mobile OS tab eviction.
- Automated `axe-core` scans verify automated WCAG rules without replacing full manual screen-reader evaluation (scheduled for Stage 18).
