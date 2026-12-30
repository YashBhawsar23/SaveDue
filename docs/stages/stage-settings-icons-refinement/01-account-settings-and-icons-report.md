# SaveDue — Account Settings Consolidation & Homepage Icon Refinement

- **Branch:** `feature-testing`
- **Starting baseline:** `1688c38` (approved simplified PWA update lifecycle on top of Stage 19.1-R `1a1fc00`)
- **Status:** Implemented and verified locally — awaiting independent review before push, merge, or deploy

---

## 1. Summary of Changes

### A. Sidebar navigation & consolidated Account Settings

- **Single navigation entry** ([AppShell.tsx](../../../apps/web/src/components/layout/AppShell.tsx), [Icons.tsx](../../../apps/web/src/components/ui/Icons.tsx), [Layout.tsx](../../../apps/web/src/components/Layout.tsx)):
  - Removed the four separate `Account`, `Profile`, `Password`, and `Sessions` entries under `ACCOUNT` on both desktop and mobile navigation drawers.
  - Added a single **`Account Settings`** link pointing to `/settings` with a matching `IconSettings` gear icon. Active styling highlights `/settings` and `/settings/*`.
  - Kept the `Administration` → `Owner` section separate with its existing `isOwner` restriction.
- **Consolidated Account Settings page** ([AccountPages.tsx](../../../apps/web/src/pages/AccountPages.tsx), [account-utils.ts](../../../apps/web/src/lib/account-utils.ts)):
  - Page heading `<h1>` and browser document title updated to **`Account Settings`** / `Account Settings · SaveDue`.
  - Sections rendered in exact required order:
    1. **Profile** (`#profile`) — read-only email address, verification status badge (`Email verified` / `Verification pending`), editable display name, readable **`Timezone`** selector (replacing `"Timezone (IANA)"` while preserving raw IANA identifiers as `<option value>`), `Use browser timezone` helper, and independent `Save changes` button.
    2. **Security** (`#security`) — compact card containing:
       - **Change password** (`#password`): collapsed by default, preserves entered password values across collapse/re-expand, retains existing `PasswordField` toggles, 10-character minimum policy, weak-password screening, current-password verification, session revocation, and password-change email notifications.
       - **Active sessions** (`#sessions`): collapsed and lazy-loaded on first open (`GET /api/sessions`), displays conservative human-readable browser/OS labels via `describeSessionDevice()` without raw user-agent strings, session IDs, or invented geographic locations, and preserves `Current device`, sign-in/expiry timestamps, `Sign out`, `Revoke`, and `Sign out other sessions`.
    3. **Reminder notifications** — unchanged controls, defaults, and privacy notices.
    4. **AI assistance** ([AiPreferencesCard.tsx](../../../apps/web/src/components/account/AiPreferencesCard.tsx)) — heading updated to `AI assistance`; all opt-in consent, explanations, and controls preserved.
    5. **Install SaveDue** ([PwaInstallCard.tsx](../../../apps/web/src/components/pwa/PwaInstallCard.tsx)) — heading updated to `Install SaveDue`; all browser install prompts, iOS Safari instructions, and installed states preserved.
    6. **Delete account** (`#delete-account`) — destructive-outline card at the bottom linking to the unchanged protected `/settings/delete-account` confirmation flow.
  - Removed the redundant account overview card, duplicate `Sign out` button, and unnecessary `Back to account` links.
- **Backward-compatible routing & fragments** ([router-hooks.ts](../../../apps/web/src/router-hooks.ts), [router.tsx](../../../apps/web/src/router.tsx), [App.tsx](../../../apps/web/src/App.tsx)):
  - Added `hash` support to `RouterLocation` and preserved hash fragments across navigation and history restoration.
  - Redirected legacy routes via `replace: true`:
    - `/settings/profile` → `/settings#profile`
    - `/settings/password` → `/settings#password` (auto-expands password form)
    - `/settings/sessions` → `/settings#sessions` (auto-expands & loads sessions)
  - Preserved safe settings fragments (`#profile`, `#password`, `#sessions`) across unauthenticated `/sign-in?returnTo=...` redirects.
  - Smoothly scrolls and moves focus to the targeted section heading while respecting `prefers-reduced-motion`.

### B. Homepage Creator social media icons

- **Clean local SVG artwork** ([HomeIcons.tsx](../../../apps/web/src/components/home/HomeIcons.tsx)):
  - Replaced the cluttered double-stroked WhatsApp path and inconsistent outlined LinkedIn mark with crisp, optically balanced `20×20` (`viewBox="0 0 24 24"`) single-colour `currentColor` symbols across Instagram, LinkedIn, and WhatsApp. Zero new icon libraries or external assets added.
- **Consistent styling & touch safety** ([FounderStorySection.tsx](../../../apps/web/src/components/home/FounderStorySection.tsx), [home.css](../../../apps/web/src/components/home/home.css)):
  - Added `.sd-social-link` preserving dark circular backgrounds (`#3a2e28`), yellow borders and icons (`#ffd641`), `44×44px` touch targets, yellow-fill/dark-icon pressed (`:active`) state, visible keyboard focus ring, and `prefers-reduced-motion`.
  - Gated hover styling strictly under `@media (hover: hover) and (pointer: fine)` to prevent sticky hover on touchscreens.
  - Preserved all three destination URLs, the exact WhatsApp prefilled message, `target="_blank"`, `rel="noopener noreferrer"`, descriptive `aria-label`s, and the Creator section copy and layout.

### C. Note on PWA update safety baseline

- Per the preceding approved commit (`1688c38`), SaveDue uses the **natural browser service worker waiting lifecycle** (no `skipWaiting()`, no `clients.claim()`, no forced reloads, and no cross-tab activation protocol). The removed `pwa-update-safety.ts` tracking hooks were intentionally **not** reintroduced; pending updates therefore never interrupt settings submissions, discard unsaved profile edits, or clear password inputs.

---

## 2. Verification Results

- **Prettier (`--check --end-of-line auto`):** PASS
- **ESLint (`npm run lint`):** PASS (`0` errors, `0` warnings after extracting `account-utils.ts`)
- **Typecheck (`npm run typecheck`):** PASS (all 5 workspaces)
- **Production build (`npm run build`):** PASS (`vite built in 709ms`, `index-n6cIT8bu.js` `337.26 kB`)
- **Unit & component suite (`npx vitest run --maxWorkers=2`):** PASS — **`69/69` files, `516/516` tests**
  - Includes new [settings-and-icons.test.tsx](../../../apps/web/src/settings-and-icons.test.tsx) (`5/5`) and updated [stage13.test.tsx](../../../apps/web/src/stage13.test.tsx) (`13/13`).
- **PostgreSQL integration suite (`npm run test:integration`):** PASS — **`24/24` files, `130/130` tests**
- **Playwright E2E suite:**
  - Full run across all 17 tests: `16/17` passed before updating a strict-mode selector in `tests/e2e/auth.spec.ts:480` (`getByLabel("Current password", { exact: true })`).
  - Targeted `tests/e2e/auth.spec.ts` after fix: **`1/1` passed** (`49.7s`), covering single `Account Settings` nav on desktop and mobile drawer, legacy `/settings/profile`, `/settings/password`, and `/settings/sessions` redirects, timezone persistence, session revocation, delete account flow, axe checks, and zero horizontal overflow across `320px`, `360px`, `390px`, `480px`, `768px`, `1024px`, and `1440px`.
  - `tests/e2e/stage13-1.spec.ts`: **passed** with `44×44px` icon dimensions, horizontal alignment, and zero overflow verified across all 7 required breakpoints (`320`–`1440px`).
  - `tests/e2e/stage19-1-pwa.spec.ts`: **`2/2` passed**.
- **Dependency audit (`npm audit --audit-level=low`):** PASS (`found 0 vulnerabilities`)
- **`git diff --check`:** PASS
- **Before & after screenshots:** Captured under `docs/stages/stage-settings-icons-refinement/screenshots/{before,after}/` (unrelated regenerated historical screenshots restored).

---

## 3. Final Account Settings Remediation (Active Sessions Freshness & Coordination)

Following independent review of `5db98f8`, a targeted follow-up remediation was applied to active-session loading and request coordination inside `SecuritySettingsSection` ([AccountPages.tsx](../../../apps/web/src/pages/AccountPages.tsx)) and [api.ts](../../../apps/web/src/api.ts):

- **Backward-compatible cancellation:** Added optional `signal?: AbortSignal` parameter to `authApi.listSessions(signal?)`.
- **Lazy load & reopen refresh:** Removed the stale `sessionsLoaded` flag so zero `GET /api/sessions` requests occur before first expansion, and reopening the section always fetches fresh active sessions from the server.
- **Monotonic request fencing & abort coordination:** Added `sessionsRequestSeqRef`, `sessionsAbortRef` (`AbortController`), and `invalidateSessionsRequests()` (invoked on unmount, collapse, new fetch, password change success, and session revocation start/success). Responses are ignored if the request sequence changed, the signal aborted, `res.aborted` is true, or `isCurrentSession(capturedGen)` is false.
- **Retry on failure:** Added a **`Retry`** button inside the sessions error alert and suppressed the misleading `"No active sessions found."` fallback while an error is displayed with an empty list.
- **Password change & revocation synchronisation:** Added synchronous `sessionActionInFlightRef` guarding `handlePasswordSubmit`, `handleRevoke`, and `handleRevokeOthers`, invalidated obsolete session-list requests before and after mutations, updated visible session rows immediately on success, and refreshed active sessions only when `sessionsExpandedRef.current` is `true` (avoiding background requests when collapsed). Disabled conflicting action buttons (`Update password`, `Revoke`, `Sign out`, `Sign out other sessions`, and `Retry`) while incompatible operations are in flight.
- **No continuous polling** and no changes to the approved PWA update lifecycle (`1688c38`), visual design, navigation, social media icons, migrations, dependencies, or backend APIs.
- **Regression tests** ([settings-and-icons.test.tsx](../../../apps/web/src/settings-and-icons.test.tsx)): Added comprehensive coverage proving (1) no session fetch before expansion, (2) reopening retrieves newly created sessions, (3) failed retrieval retries successfully, (4) password change refreshes active sessions, (5) delayed stale responses cannot overwrite state after password change **or** revocation, (6) current-session sign-out, individual revocation, and bulk revocation continue working, and (7) profile edits and entered password values are preserved across disclosure toggles.

### Final Verification Results (Remediation Run)

- **Prettier (`--end-of-line auto`):** PASS
- **ESLint (`npm run lint`):** PASS (`0` errors, `0` warnings)
- **Typecheck (`npm run typecheck`):** PASS (all 5 workspaces)
- **Production build (`npm run build`):** PASS (`vite built in 2.83s`, `index-BlWhK3Dq.js` `337.28 kB`)
- **Unit & component suite (`npx vitest run --maxWorkers=2`):** PASS — **`69/69` files, `517/517` tests** (`128.55s`)
- **PostgreSQL integration suite (`npm run test:integration`):** PASS — **`24/24` files, `130/130` tests** (`279.52s`)
- **Playwright E2E suite (`npx playwright test`):** PASS — **`17/17` tests** in one uninterrupted run (`5.2m`), including `auth.spec.ts` (`42.6s`), `stage13-1.spec.ts` (`16.3s`), and `stage19-1-pwa.spec.ts` (`2/2`)
- **Dependency audit (`npm audit --audit-level=low`):** PASS (`found 0 vulnerabilities`)
- **`git diff --check`:** PASS
- **Unrelated historical screenshots:** Restored before commit.
