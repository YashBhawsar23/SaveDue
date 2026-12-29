# Stage 19.1 — Security Assessment

## Scope

Focused review of the PWA implementation across service worker scope, cache isolation, privacy, authentication, session transitions, CSRF, XSS, redirects, update races, cache exhaustion, logging, and rollback.

## Findings and Mitigations

| Area                                | Risk Assessed                                                  | Status / Control                                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-account data leakage          | Private responses cached under shared origin Cache Storage     | **Mitigated.** Exact build-time static allowlist excludes `/api/*`, `/`, `/index.html`, and all navigations. Verified with live private canary audit in `tests/e2e/stage19-1-pwa.spec.ts`.                             |
| Service worker scope & origin       | Overbroad or external worker script registration               | **Mitigated.** Same-origin `/sw.js`, explicit `Service-Worker-Allowed: /`, `worker-src 'self'`, `updateViaCache: "none"`, production-only + `window.isSecureContext` gating, zero `importScripts`.                     |
| Cache poisoning                     | Caching redirects, errors, opaque, or mismatched MIME types    | **Mitigated.** `credentials: "omit"`, `redirect: "error"`, `status === 200`, `type === "basic"`, MIME prefix check, `private`/`no-store` rejection.                                                                    |
| Private data persistence            | Storing install flags, drafts, or user data in storage         | **Mitigated.** Deferred install prompt held strictly in memory; zero `localStorage`, `sessionStorage`, or IndexedDB writes added. Verified in unit and E2E tests.                                                      |
| Authentication & token-bearing URLs | Reset/verification/unsubscribe tokens intercepted or cached    | **Mitigated.** Navigations never cached; static asset matching rejects `url.search !== ""`; `Authorization` header requests bypass SW completely.                                                                      |
| CSRF & mutation safety              | Cached or queued `POST`/`PUT`/`PATCH`/`DELETE` requests        | **Mitigated.** Non-`GET` requests return immediately before `event.respondWith`; zero offline mutation queue or Background Sync.                                                                                       |
| XSS in offline screen               | Inline scripts or styles weakened CSP                          | **Mitigated.** `offline.html` uses external `offline.css` and pure HTML anchor `<a href="">`; zero inline `<script>`, `<style>`, or event handlers; `PRODUCTION_HTML_CSP` stays free of `unsafe-inline`/`unsafe-eval`. |
| Update races & draft loss           | Mid-edit reload or mixed-version lazy chunks                   | **Mitigated.** No automatic `skipWaiting()` or `clients.claim()`; waiting worker shows calm notice until user saves work and reopens. Fresh `index.html` loads new-build hashes directly from network.                 |
| Cache exhaustion (DoS)              | Unbounded Cache Storage growth                                 | **Mitigated.** `MAX_CACHE_ENTRIES = 100`, `MAX_ASSET_BYTES = 2 MiB`, `MAX_TOTAL_CACHE_BYTES = 10 MiB` enforced at build time and runtime; partial install caches deleted on failure.                                   |
| Sensitive logging                   | Leaking URLs/notes/tokens in SW or install handlers            | **Mitigated.** Zero `console.log` of URLs, tokens, or payloads in `sw-template.js` or `pwa.ts`.                                                                                                                        |
| Web Share Target                    | Transient shared URL leakage / SW suspension / cold-start auth | **Deferred (clean gate decision).** No `share_target` manifest entry and no `/share-target` endpoint added; zero attack surface introduced.                                                                            |

## Residual Risks & Honest Limitations

- **Zero critical or high-severity findings remain.**
- **No automated test substitutes for physical-device verification:** Native Android Chrome, iOS/iPadOS Safari, Windows Chrome, and Windows Edge installation/shortcuts/offline behavior over production HTTPS are marked `NOT VERIFIED` until tested on real devices (see `06-installation-and-device-compatibility.md`).
- **CSP compatibility check note:** Because `PRODUCTION_HTML_CSP` excludes `'unsafe-inline'`, future edits to `offline.html` must continue using external stylesheets and zero inline scripts.
