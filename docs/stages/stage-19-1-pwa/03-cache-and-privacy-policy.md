# Stage 19.1 — Cache and Privacy Policy

## Cache Storage Namespace and Limits

- **Namespace:** `savedue-static-<buildVersion>` (where `<buildVersion>` is a deterministic 16-hex-char SHA-256 hash of all allowlisted paths and file bytes, the `sw-template.js` source bytes, `CACHE_PREFIX`, `NETWORK_FIRST_PATHS`, cache limits, and `OFFLINE_CSP`).
- **Limits enforced at build time (`build-sw.mjs`) and on every Cache Storage write path (`sw-template.js`, serialized via `cacheWriteChain`):**
  - `MAX_CACHE_ENTRIES = 100`
  - `MAX_ASSET_BYTES = 2 MiB` per file
  - `MAX_TOTAL_CACHE_BYTES = 10 MiB` total budget
- **Install safety:** Before precaching, the worker checks `caches.has(CACHE_NAME)`. On a failed install, `CACHE_NAME` is deleted **only** when it did not already exist — never deleting or corrupting a cache owned by an active or waiting worker.
- **Cleanup:** On `activate`, deletes **only** caches matching `savedue-static-*` whose name differs from the active `CACHE_NAME`. Unrelated origin caches are never modified or deleted.

## Permitted Cache Content (Exact Allowlist)

Only exact, build-emitted, public, non-personal static paths generated into `ALLOWED_PATHS` inside `dist/sw.js`:

- Versioned/hashed `/assets/*.js`, `/assets/*.css`, `/assets/*.woff`, `/assets/*.woff2`
- Branded `/icons/*.png` (app icons + shortcut icons)
- `/manifest.webmanifest` (network-first with cache fallback)
- `/offline.html` and `/offline.css` (network-first with cache fallback)

Every cached response must satisfy ALL of:

1. `ALLOWED_PATHS.has(pathname)` is `true`
2. HTTP `200 OK`
3. `response.type === "basic"` (same-origin, non-opaque)
4. `response.redirected === false`
5. `Cache-Control` does NOT contain `private` or `no-store`
6. `Content-Type` matches the expected extension MIME prefix
7. Body byte length `<= 2 MiB` and cumulative budget `<= 10 MiB`

Precache fetches execute with `{ credentials: "omit", redirect: "error", cache: "reload" }` so session cookies are never transmitted while populating static caches.

## Strictly Prohibited Cache Content

Never stored in Cache Storage, `localStorage`, `sessionStorage`, or IndexedDB:

- `/` or `/index.html` or any HTML document navigation response
- Authenticated API responses (`/api/*`)
- Internal operational responses (`/internal/*`, `/health`, `/ready`, `/docs/*`, `/openapi.json`)
- Saved resource URLs, titles, descriptions, or extracted webpage text
- Personal notes, categories, tags, or AI suggestions
- Reminders, notifications, emails, or owner account directories
- Session cookies, CSRF state, password reset tokens, email verification tokens, or unsubscribe tokens
- Shared URL drafts or share-target payloads (Web Share Target is deferred)
- Any non-`GET` request (`POST`, `PUT`, `PATCH`, `DELETE`)
- Any URL with query parameters (`url.search !== ""`) for static asset matching
- Any request with an `Authorization` header
- Any cross-origin request

## Offline Navigation Fallback

- All `GET` document navigations (`request.mode === "navigate"`) go directly to the network.
- Only when `fetch(request)` rejects with a genuine network error does the service worker return the cached public `/offline.html` with HTTP `503 Service Unavailable` and restrictive security headers:
  - `Content-Type: text/html; charset=utf-8`
  - `Cache-Control: no-store`
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
- HTTP error responses (`401`, `403`, `404`, `500`) resolve normally from `fetch()` and are **never** masked by `offline.html`.
- API requests never receive offline HTML.
- Failed in-app mutations (e.g., saving a link while offline) display an error alert, keep in-memory draft inputs intact, never queue silently, and never falsely claim success.
