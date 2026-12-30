# Stage 21 — Architecture & Security Design: SaveDue Browser Extension

- **Date:** 2026-12-30
- **Branch:** `feature-testing`
- **Starting baseline:** `156dd66`
- **Production web origin:** `https://savedue.online`
- **Extension version:** `1.0.0` (Manifest V3)
- **Distribution model:** Manual unpacked installation via versioned ZIP + SHA-256 checksum (no store developer fee, no extra servers)

---

## 1. Architectural Strategy

SaveDue uses a **thin Manifest V3 browser extension** paired with a **first-party web capture route (`/capture`)** inside the existing SaveDue web application:

1. The extension contains **zero backend logic, zero API tokens, zero cookie access, zero content scripts, and zero network requests (`connect-src 'none'`)**.
2. Clicking **Save to SaveDue** in the toolbar popup — or choosing **Save current page to SaveDue** / **Save link to SaveDue** from the context menu — validates the candidate URL locally and opens a compact first-party popup window (`460×680`, with automatic normal-tab fallback) at:
   ```text
   https://savedue.online/capture#url=<encodeURIComponent(validatedOriginalUrl)>
   ```
3. All authentication, session checks, CSRF/origin enforcement, duplicate detection, private notes, categories, tags, timezone-aware reminders, extraction queuing, optional AI enrichment, and PostgreSQL RLS isolation remain 100% inside the existing trusted SaveDue web application and API.

### Why a first-party capture window instead of an embedded extension UI calling APIs?

- Avoids broadening `host_permissions` or weakening CORS / `SameSite` cookie protections.
- Avoids creating secondary extension tokens or copying/reading session cookies.
- Avoids duplicating React, validation forms, reminder timezone logic, or Quick Save state inside the extension package (keeping the extension tiny, well under 500 KB).
- Reuses every existing SaveDue security control (`x-sr-expected-user-id`, `x-sr-expected-session-id`, `SESSION_CONTEXT_MISMATCH`, `BroadcastChannel`, dirty-form guard, duplicate-link detection, and strict server-side CSP).

---

## 2. Repository Baseline Findings

Verified against commit `156dd66`:

- **Monorepo workspaces:** `packages/shared`, `packages/database`, `apps/api`, `apps/web`, `apps/worker` (Node `>=26.15.1`, npm workspaces, TypeScript `5.9.3`, Vite `8.4.5`, Vitest `5.1.2`, Playwright `1.66.1`).
- **Existing URL validation:** `packages/shared/src/resource-url.ts` (`validateAndNormalizeResourceUrl`, `RESOURCE_URL_MAX_BYTES = 2048`, rejects control chars, backslashes, credentials, percent-encoded hosts, ambiguous numeric IPv4, malformed percent escapes, non-HTTP(S) schemes).
- **Resource creation API:** `POST /api/resources` via `apps/web/src/lib/resources-api.ts` (`resourcesApi.create(payload, authContext)`), accepting `url`, optional `title`, `description`, `categoryId`, `tagIds`, `note`, and timezone-aware `reminder`. Returns `RESOURCE_DUPLICATE` with `existingResourceId` on duplicate normalised URLs.
- **Session & cross-tab safety:** `apps/web/src/auth-context.tsx` uses `BroadcastChannel("savedue-auth-events")` (`signed-in`, `signed-out`, `account-deleted`, `session-revoked`) and monotonic `sessionGeneration`. `captureExpectedAuthContext()` attaches `x-sr-expected-user-id` and `x-sr-expected-session-id`.
- **Routing:** Custom history-index router (`apps/web/src/router.tsx` and `router-hooks.ts`) with `hash` support and `__srIdx` / `__srScope` history state.
- **Static serving & CSP:** `apps/api/src/static-web.ts` serves `index.html` with `cache-control: no-cache` for extensionless SPA routes (including `/capture` and `/extension`). `apps/api/src/app.ts` applies `PRODUCTION_HTML_CSP` with `frame-ancestors 'none'`, `script-src 'self'`, `connect-src 'self'`, etc.
- **PWA lifecycle:** `apps/web/pwa/sw-template.js` uses the natural browser waiting lifecycle (no `skipWaiting()`, no `clients.claim()`, no forced reloads). `PwaUpdateBanner` only renders on `/app*` and `/settings*`. Document navigations are never cached by the service worker.
- **Unrelated approved work preserved:** Account Settings consolidation (`5db98f8`), active-session freshness remediation (`156dd66`), social media icon refinements, and simplified PWA update lifecycle (`1688c38`).

---

## 3. Permission Model (Least Privilege)

```json
{
  "permissions": ["activeTab", "contextMenus"]
}
```

| Permission     | Why required                                                                                                       | What it cannot do                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `activeTab`    | Reads the active tab's title and URL only after the user explicitly clicks the toolbar icon or invokes the action. | Cannot monitor tabs in the background, read other tabs, or access pages without user gesture. |
| `contextMenus` | Registers **Save current page to SaveDue** (`page`) and **Save link to SaveDue** (`link`).                         | Cannot read page contents, intercept requests, or inject scripts.                             |

Explicitly omitted: `<all_urls>`, `host_permissions`, `cookies`, `history`, `clipboardRead`, `tabs`, `scripting`, `storage`, `webRequest`, `content_scripts`.

---

## 4. Safe Capture Handoff Design

- **Shared validator module:** `packages/shared/src/capture-handoff.ts` (Zod-free, browser-safe, zero Node imports).
- **Format:** `/capture#url=<encodeURIComponent(validatedOriginalUrl)>` or `/capture#invalid=1` (when a context menu link fails validation, preventing raw invalid URLs from leaving the browser).
- **Single decode only:** `parseCaptureFragment()` checks exact key/value shape (`#url=...`), enforces `CAPTURE_MAX_FRAGMENT_LENGTH = 6144`, performs **one** `decodeURIComponent()` call, and runs `validateCapturableUrl()`.
- **Sensitive SaveDue URL exclusion:** Rejects URLs on the SaveDue origin matching auth, verification, password-reset, unsubscribe, settings, owner-admin, or capture paths so sensitive links are never saved accidentally.
- **Prompt address-bar scrubbing:** On mount, `/capture` reads `window.location.hash` once into temporary React memory and immediately calls `window.history.replaceState(window.history.state, "", "/capture")`.
- **No query leakage:** Captured URLs are never placed in query parameters, `returnTo` redirects, logs, analytics, or persistent browser storage (`localStorage` / `sessionStorage`).
- **Privacy limitation (explicitly documented):** URL fragments are not transmitted in HTTP requests or `Referer` headers to the server. However, the **initial navigation URL** (including `#url=...`) may still appear temporarily in the browser's local navigation history or session-restore database until scrubbed. It is not completely invisible to the local browser profile.

---

## 5. Authentication & Account Isolation Flow

- **Already signed in:** `/capture` displays the prefilled editable URL, optional private note, optional category/tags, optional timezone-aware reminder, and **Save link** button.
- **Not signed in:** `/capture` keeps the pending URL strictly in temporary React state and **never** appends it to `/sign-in?returnTo=...`. It offers **Sign in in new tab** (`target="_blank" rel="noopener noreferrer"`) and **I've signed in — continue**. Cross-tab `BroadcastChannel` (`signed-in`) refreshes auth automatically when sign-in finishes. Resources are **never** auto-saved without an explicit click on **Save link**.
- **Account switch while open:** If `account.user.id` changes, `/capture` immediately clears account-bound drafts (private note, category, tags, reminder), prior errors, duplicate links, and saved state, and displays a clear warning requiring explicit confirmation before saving to the newly active account.
- **Session expiry / context mismatch:** Handles HTTP `401` and `409 SESSION_CONTEXT_MISMATCH` via existing `captureExpectedAuthContext()` and `AuthProvider` safeguards, preserving the pending URL in memory so the user can sign in and retry without losing context.

---

## 6. Content Security Policy

Extension pages CSP (`manifest.json`):

```text
script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none';
```

(No remote scripts, no inline script execution, no `eval`, no outbound fetch/XHR from the extension.)

---

## 7. Packaging & Reproducibility

- Build script: `npm run build --workspace=@saved-resources/extension` compiles TypeScript + Vite into `apps/extension/dist/`.
- Packaging script: `scripts/package-extension.mjs` (zero new npm dependencies, Python `zipfile` with fixed DOS timestamp `1980-01-01 00:00:00` and sorted paths) outputs:
  - `dist/extension/`
  - `dist/savedue-extension-v1.0.0.zip` (`manifest.json` at root)
  - `dist/savedue-extension-v1.0.0.sha256`
- Production package always targets `https://savedue.online` and fails closed if any loopback origin, `.env`, `.map`, `node_modules`, secret, or unexpected file is present.
