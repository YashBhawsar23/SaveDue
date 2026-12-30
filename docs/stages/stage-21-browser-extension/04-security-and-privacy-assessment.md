# Stage 21 — Security & Privacy Assessment

- **Date:** 2026-12-30
- **Component:** SaveDue MV3 Browser Extension v1.0.0 & `/capture` route

---

## 1. Threat Model & Control Verification

| Control / Threat                      | Status | Evidence                                                                                                                                                                                                                                                         |
| ------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Minimal MV3 permissions               | PASS   | `manifest.json` requests only `["activeTab", "contextMenus"]`. Zero `host_permissions`, `<all_urls>`, `cookies`, `history`, `clipboardRead`, `tabs`, `scripting`, `storage`, `webRequest`, or `content_scripts`.                                                 |
| Zero extension network activity       | PASS   | `content_security_policy.extension_pages` enforces `connect-src 'none'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none';`. Confirmed `0` CSP/console errors in Chromium, Edge, and Brave.                                              |
| No credential or cookie access        | PASS   | Extension never reads, copies, stores, or transmits session cookies, passwords, API keys, or tokens. All auth stays on `https://savedue.online`.                                                                                                                 |
| Untrusted title & URL XSS prevention  | PASS   | Extension popup renders titles/URLs strictly via `textContent` (zero `innerHTML`). React renders captured values as plain text. Verified with `<img src=x onerror=alert(1)>` unit test.                                                                          |
| Unsafe scheme & URL validation        | PASS   | Shared `validateCapturableUrl()` rejects `chrome://`, `edge://`, `brave://`, `about:`, `view-source:`, `file://`, `javascript:`, `data:`, `blob:`, `mailto:`, `ftp:`, embedded credentials, control chars, malformed encodings, and URLs > `2048` UTF-8 bytes.   |
| Sensitive SaveDue URL blocking        | PASS   | Blocks `/sign-in`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email*`, `/unsubscribe`, `/settings*`, `/app/owner`, `/capture`, `/api*`, `/internal*`, `/docs*` on the SaveDue origin (case-insensitive, collapsed-slash safe).                 |
| Double-decode & fragment injection    | PASS   | `parseCaptureFragment()` enforces exact `#url=<encoded>` format, length `<= 6144`, rejects extra `&`/`#`/unknown keys, and performs exactly one `decodeURIComponent()` call. `javascript%253Aalert(1)` is rejected.                                              |
| Auth `returnTo` & log leakage         | PASS   | `/capture` scrubs `window.location.hash` promptly via `history.replaceState` and never puts captured URLs into query strings, `returnTo`, analytics, or persistent storage. Unauthenticated **Sign in in new tab** links strictly to `/sign-in`.                 |
| Multi-user isolation & account switch | PASS   | `AuthenticatedCaptureForm` is keyed by `account.user.id`. Account switch wipes private note, category, tags, reminder, duplicate link, and errors, and requires explicit confirmation before saving. Verified in unit tests and real-browser E2E (Alice vs Bob). |
| Session expiry & context mismatch     | PASS   | Uses `captureExpectedAuthContext()` (`x-sr-expected-user-id`, `x-sr-expected-session-id`) and handles HTTP `401` / `409 SESSION_CONTEXT_MISMATCH` without losing the pending URL or submitting under the wrong account.                                          |
| Package integrity & secrets check     | PASS   | `scripts/package-extension.mjs` fails closed on `.env`, `.map`, `node_modules`, symlinks, private keys, secret env names, local paths, and loopback origins. Reproducible deterministic ZIP with SHA-256 verified identical across consecutive builds.           |
| Zero tracking & AI privacy            | PASS   | No analytics, no telemetry, no background polling, no webpage content scraping. Private notes remain excluded from AI processing and AI stays strictly opt-in.                                                                                                   |
| PWA caching safety                    | PASS   | Natural SW waiting lifecycle preserved (`1688c38`). Document navigations (`/capture`, `/extension`) and API responses are never cached.                                                                                                                          |

---

## 2. Documented Privacy Limitations (Explicit Disclosure)

1. **Browser-local navigation history:** Although URL fragments (`#url=…`) are not transmitted in HTTP requests or `Referer` headers to SaveDue servers, the initial navigation URL opened by the browser (including the `#url=` fragment) may still be recorded transiently in the local browser profile's history or session-restore database until cleared.
2. **Unsaved temporary drafts:** Unsaved URLs, private notes, categories, tags, and reminders entered in `/capture` live exclusively in page memory and are lost if the capture window is closed before saving.
3. **Unpacked manual distribution:** Manually loaded unpacked extensions do not receive cryptographic store signatures or automatic browser-store updates. Users should verify the SHA-256 checksum of every downloaded release ZIP before extracting and reloading.
