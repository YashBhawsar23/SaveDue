# Stage 22 / 22-R — Indexing and Route Policy Matrix

All route classifications are centralised in `packages/shared/src/seo.ts` (`classifyRouteForSeo()`) and enforced strictly 1:1 across Fastify (`apps/api/src/static-web.ts`, `apps/api/src/app.ts`) and the React router (`apps/web/src/App.tsx`, `apps/web/src/lib/seo-head.ts`).

## 1. Three-Mode Canonical-Host Indexing Gate (`FIX-S22R-01`)

`resolveRequestIndexingMode(nodeEnv, appPublicOrigin, rawHostHeader)` evaluates **both** server configuration and the immediate HTTP `Host` header (never `X-Forwarded-Host`; Fastify `trustProxy` remains `false`):

| Mode                            | Condition                                                                                                                                                                      | `/robots.txt`                                                         | `/sitemap.xml`                       | Public HTML (`/` & `/extension`)                                                                         | Static Assets                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `canonical_production`          | `NODE_ENV === "production"`, `APP_PUBLIC_ORIGIN === "https://savedue.online"`, AND `Host` is `savedue.online` (optional `:443`)                                                | `Allow: /` + `Sitemap: https://savedue.online/sitemap.xml`            | `200` XML (no `X-Robots-Tag`)        | `200`, prerendered `<meta name="robots" content="index, follow" />`, no `X-Robots-Tag`                   | No `X-Robots-Tag`                 |
| `non_canonical_production_host` | Canonical production config, **but** `Host` is anything else (e.g. `savedue-private-beta.onrender.com`, `www.savedue.online`, unexpected/missing/malformed host, non-443 port) | `Allow: /` (**no** `Sitemap:`) + `X-Robots-Tag: noindex, nofollow`    | **`404`** JSON + `noindex, nofollow` | `200`, `X-Robots-Tag: noindex, nofollow`, rewritten `<meta name="robots" content="noindex, nofollow" />` | `X-Robots-Tag: noindex, nofollow` |
| `non_production`                | `NODE_ENV !== "production"` OR `APP_PUBLIC_ORIGIN !== "https://savedue.online"`                                                                                                | `Disallow: /` (**no** `Sitemap:`) + `X-Robots-Tag: noindex, nofollow` | **`404`** JSON + `noindex, nofollow` | `200`, `X-Robots-Tag: noindex, nofollow`, rewritten `<meta name="robots" content="noindex, nofollow" />` | `X-Robots-Tag: noindex, nofollow` |

### Why `non_canonical_production_host` Returns `Allow: /` (Without Sitemap)

On the legacy Render hostname (`savedue-private-beta.onrender.com`), returning `Disallow: /` would prevent search engines from crawling the page and seeing its `X-Robots-Tag: noindex, nofollow` header and `<meta name="robots" content="noindex, nofollow">` tag (which can leave externally linked URLs as "Indexed, though blocked by robots.txt"). Returning `Allow: /` without a `Sitemap:` line ensures crawlers observe the explicit `noindex, nofollow` directive while `sitemap.xml` returns `404`.

> **Important:** In `non_production` mode (staging/dev/test), `robots.txt` `Disallow: /` prevents crawling rather than guaranteeing deindexing if external links already exist; `X-Robots-Tag: noindex, nofollow` handles any URL that is fetched.

### Render Proxy Security Rationale

- Render's edge load balancer routes requests to the Node container using the verified HTTP `Host` header (`savedue.online` vs `savedue-private-beta.onrender.com`).
- `X-Forwarded-Host` is **never** trusted or read, and Fastify `trustProxy` stays `false`.
- Canonical URLs, sitemap URLs, and redirect destinations are **never** constructed from `Host` or `X-Forwarded-Host`.
- Client-side `applyDocumentSeo()` also enforces `noindex, nofollow` whenever `window.location.hostname !== "savedue.online"`, preventing contradiction between HTTP headers and JS-updated DOM.

## 2. Exact-Match Production Route Matrix (`FIX-S22R-02`)

`stripSeoQueryAndHash()` preserves exact path slashes (no duplicate-slash collapsing, no silent trailing-slash stripping) so server status codes, prerendered HTML, and React's `switch (location.pathname)` agree 1:1.

| Route Pattern                                                                            | Classification  | HTTP Status | `X-Robots-Tag`           | HTML `<meta name="robots">` | Canonical URL                      | In Sitemap | Payload Source                    |
| ---------------------------------------------------------------------------------------- | --------------- | ----------- | ------------------------ | --------------------------- | ---------------------------------- | ---------- | --------------------------------- |
| `/`                                                                                      | `indexable`     | `200`       | _(omitted on canonical)_ | `index, follow` (canonical) | `https://savedue.online/`          | Yes        | `dist/seo/home.html`              |
| `/extension`                                                                             | `indexable`     | `200`       | _(omitted on canonical)_ | `index, follow` (canonical) | `https://savedue.online/extension` | Yes        | `dist/seo/extension.html`         |
| `/extension/` (optional safe query string)                                               | Redirect        | `301`       | On non-canonical         | —                           | `Location: /extension[?query]`     | No         | Empty redirect (tokens untouched) |
| `/extension//`, `/extension///`, `//`, `//extension`                                     | `unknown`       | **`404`**   | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html` (Not Found UI)  |
| `/sign-in/`, `/app/`, `/settings/`                                                       | `unknown`       | **`404`**   | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html` (Not Found UI)  |
| `/register`, `/sign-in`, `/forgot-password`, `/reset-password`                           | `noindex_known` | `200`       | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/verify-email-pending`, `/verify-email`, `/account-deleted`, `/unsubscribe`, `/capture` | `noindex_known` | `200`       | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app`, `/app/dashboard`, `/app/owner`, `/app/reminders`, `/app/notifications`           | `noindex_known` | `200`       | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app/resources/new`, `/:id`, `/:id/edit`, `/app/categories`, `/app/tags`                | `noindex_known` | `200`       | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/settings`, `/settings/{profile,password,sessions,delete-account}`                      | `noindex_known` | `200`       | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/offline.html`                                                                          | PWA fallback    | `200`       | `noindex, nofollow`      | —                           | —                                  | No         | `dist/offline.html`               |
| `/api/*`, `/internal/*`, `/health`, `/ready`, `/docs*`, `/openapi.json`                  | API / ops       | Per route   | `noindex, nofollow`      | —                           | —                                  | No         | JSON / Swagger                    |
| `/seo/*`                                                                                 | Internal guard  | `404`       | `noindex, nofollow`      | —                           | —                                  | No         | JSON 404                          |
| `/privacy`, `/terms`, `/contact`, `/index.html`, unknown paths                           | `unknown`       | **`404`**   | `noindex, nofollow`      | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html` (Not Found UI)  |
| Missing assets (`/assets/x.js`, `*.map`)                                                 | Missing asset   | `404`       | `noindex, nofollow`      | —                           | —                                  | No         | JSON 404                          |
