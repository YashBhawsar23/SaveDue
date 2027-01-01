# Stage 23 — Browser Extension Integration

## 1. Zero New Permissions, Zero Migrations

The SaveDue Manifest V3 extension (`apps/extension`) retains its existing minimal permissions (`activeTab`, `contextMenus`) — no content scripts, no history access, no broad host permissions, and no DB schema changes.

## 2. Safe Optional Title Handoff (`packages/shared/src/capture-handoff.ts`)

- Added optional `CAPTURE_TITLE_FRAGMENT_KEY = "title"` supporting strictly `#url=<encoded>` or `#url=<encoded>&title=<encoded>` (rejecting duplicate keys, third parameters, and invalid encodings).
- Single `decodeURIComponent()` call per parameter; titles pass through `evaluateTitleQuality()` so error pages, CAPTCHAs, generic labels, markup, and control characters are discarded silently.
- Backward-compatible: older extension builds sending only `#url=<encoded>` continue working unchanged.

## 3. Strict Link-Capture Isolation

- **Toolbar popup (`Save to SaveDue`)** and **`Save current page to SaveDue`** context menu: pass `activeTab?.title` / `tab?.title` strictly for the active page.
- **`Save link to SaveDue`** context menu: passes **no** title — explicitly never leaks the surrounding page's title onto an unrelated hyperlink.
- **First-party capture page (`apps/web/src/pages/CapturePage.tsx`):** Scrubs both `#url=` and `&title=` from browser history and router state immediately on mount; clears pre-auth/bound title on sign-out, expiry, or account switch; presents the captured title in an editable `Title` field when provided so the user can review, edit, or clear it before saving (clearing lets SaveDue auto-title from the page).
