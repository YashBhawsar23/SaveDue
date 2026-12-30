# Stage 21 / 21-R — Browser Compatibility & Verification Matrix

- **Date:** 2026-12-30
- **Extension version:** `1.0.0` (Manifest V3, `minimum_chrome_version: "116"`)
- **Production package SHA-256:** `be2a5c30104044ef9a930d68ca7200d3b1e8d7ff79a6f89c1a7af5df92e337bf`

## 1. Browser Loading & Runtime Matrix

| Browser                                         | Platform        | Verification Method                                                                        | Status               | Notes                                                                                                                                                                                                                                     |
| ----------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chromium** (Playwright bundled full Chromium) | Windows desktop | Automated `launchPersistentContext` (`channel: "chromium"`) loading unpacked extension     | **PASS (AUTOMATED)** | Service worker registered (`background.js`), popup rendered cleanly at `360px`, real `chrome.windows.create` / `chrome.tabs.create` handoff verified against eligible HTTP fixture page, `0` console/CSP errors, `0` axe-core violations. |
| **Microsoft Edge** (`msedge.exe`)               | Windows desktop | Automated `launchPersistentContext` (`executablePath`) loading production `dist/extension` | **PASS (AUTOMATED)** | Service worker registered (`background.js`), popup rendered `SaveDue` heading cleanly, `0` console/CSP errors.                                                                                                                            |
| **Brave** (`brave.exe`)                         | Windows desktop | Automated `launchPersistentContext` (`executablePath`) loading production `dist/extension` | **PASS (AUTOMATED)** | Service worker registered (`background.js`), popup rendered `SaveDue` heading cleanly, `0` console/CSP errors.                                                                                                                            |
| **Google Chrome**                               | Desktop         | Not installed on this verification host                                                    | **NOT VERIFIED**     | Uses the identical Chromium MV3 engine verified above; run manual smoke test before public release.                                                                                                                                       |
| Other Chromium browsers (Vivaldi, Arc, Opera)   | Desktop         | Not tested                                                                                 | **NOT VERIFIED**     | Expected compatible with MV3 unpacked extensions.                                                                                                                                                                                         |
| Firefox / Safari / Mobile                       | —               | Out of scope                                                                               | **NOT APPLICABLE**   | Excluded from Stage 21.                                                                                                                                                                                                                   |

## 2. End-to-End Workflow Coverage Distinction

| Workflow Step                                                                                                     | Coverage Type                                                                             | Status                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Load unpacked MV3 extension & service worker startup                                                              | Automated (Chromium, Edge, Brave)                                                         | **PASS**                                                     |
| Popup rendering, CSP, `360px` layout & axe-core                                                                   | Automated (Chromium restricted state + unit DOM tests for capturable & restricted states) | **PASS**                                                     |
| Service worker `windows.create` popup capture → `/capture#url=…`                                                  | Automated (real Chromium MV3 runtime + HTTP fixture page)                                 | **PASS**                                                     |
| Hyperlink target distinct from containing page                                                                    | Automated (unit `handleContextMenuClick` + real Chromium MV3 `tabs.create` handoff)       | **PASS**                                                     |
| Popup-to-tab fallback when `windows.create` fails                                                                 | Automated (unit test)                                                                     | **PASS**                                                     |
| `/capture` save with private note & reminder → visible in library                                                 | Automated (Playwright E2E)                                                                | **PASS**                                                     |
| Unauthenticated continuation (no `returnTo` URL leak, no auto-save)                                               | Automated (unit + Playwright E2E)                                                         | **PASS**                                                     |
| Duplicate-link handling & multi-user isolation (Alice vs Bob)                                                     | Automated (unit + Playwright E2E)                                                         | **PASS**                                                     |
| Alice→Bob draft clearing (incl. edited URL), sign-out clearing, delayed response fencing, router-state hash scrub | Automated (unit tests)                                                                    | **PASS**                                                     |
| Native OS toolbar icon click on live desktop browser chrome                                                       | Manual interactive GUI                                                                    | **NOT VERIFIED** (requires interactive desktop user session) |
| Native OS right-click context menu click (**Save current page** / **Save link**)                                  | Manual interactive GUI                                                                    | **NOT VERIFIED** (requires interactive desktop user session) |

### Manual Desktop Checklist (Before Public Release)

1. Load `dist/extension` unpacked in desktop Google Chrome, Microsoft Edge, and Brave.
2. Visit an ordinary article page (e.g. `https://example.com`), click the pinned SaveDue toolbar icon, confirm title/URL preview, click **Save to SaveDue**, save with note & reminder, and verify in Library.
3. Right-click the page → **Save current page to SaveDue** and confirm prefilled URL.
4. Right-click a hyperlink → **Save link to SaveDue** and confirm the **hyperlink destination** (not the containing page) is prefilled.
5. Visit `chrome://extensions` and confirm the popup displays the restricted-page notice cleanly.
