# Stage 22 — Indexing and Route Policy Matrix

All route classifications are centralised in `packages/shared/src/seo.ts` (`classifyRouteForSeo()`) and enforced by both the Fastify server (`apps/api/src/static-web.ts` and `apps/api/src/app.ts`) and the SPA client (`apps/web/src/lib/seo-head.ts`).

## 1. Environment Gate

Indexing is permitted **strictly** when:

```ts
NODE_ENV === "production" &&
  appPublicOrigin.trim().replace(/\/+$/, "") === "https://savedue.online";
```

On every other environment or origin (local development, test, staging, preview deployments, `https://savedue-private-beta.onrender.com`, `http://savedue.online`, `https://www.savedue.online`):

- `/robots.txt` returns `User-agent: *\nDisallow: /\n` (no `Allow: /`, no `Sitemap:`).
- `/sitemap.xml` includes `X-Robots-Tag: noindex, nofollow`.
- All HTML and static asset responses include `X-Robots-Tag: noindex, nofollow`.

Canonical URLs, sitemap entries, and `robots.txt` sitemap URLs are **never** derived from the HTTP `Host` header.

## 2. Production Route Matrix (`NODE_ENV=production`, `APP_PUBLIC_ORIGIN=https://savedue.online`)

| Route Pattern                                                       | Classification  | HTTP Status | `X-Robots-Tag`      | HTML `<meta name="robots">` | Canonical URL                      | In Sitemap | Payload Source                    |
| ------------------------------------------------------------------- | --------------- | ----------- | ------------------- | --------------------------- | ---------------------------------- | ---------- | --------------------------------- |
| `/`                                                                 | `indexable`     | `200`       | _(omitted)_         | `index, follow`             | `https://savedue.online/`          | Yes        | `dist/seo/home.html`              |
| `/extension`                                                        | `indexable`     | `200`       | _(omitted)_         | `index, follow`             | `https://savedue.online/extension` | Yes        | `dist/seo/extension.html`         |
| `/extension/`                                                       | Redirect        | `301`       | —                   | —                           | `Location: /extension`             | No         | Empty redirect                    |
| `/robots.txt`                                                       | SEO endpoint    | `200`       | _(omitted)_         | —                           | —                                  | No         | Dynamic `buildRobotsTxt()`        |
| `/sitemap.xml`                                                      | SEO endpoint    | `200`       | _(omitted)_         | —                           | —                                  | No         | Dynamic `buildSitemapXml()`       |
| `/register`, `/sign-in`                                             | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/forgot-password`, `/reset-password`                               | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/verify-email-pending`, `/verify-email`                            | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/account-deleted`, `/unsubscribe`                                  | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/capture`                                                          | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app`, `/app/dashboard`, `/app/owner`                              | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app/reminders`, `/app/notifications`                              | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app/resources/new`, `/:id`, `/:id/edit`                           | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/app/categories`, `/app/tags`                                      | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/settings`, `/settings/{profile,password,sessions,delete-account}` | `noindex_known` | `200`       | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html`                 |
| `/offline.html`                                                     | PWA fallback    | `200`       | `noindex, nofollow` | —                           | —                                  | No         | `dist/offline.html`               |
| `/api/*`, `/internal/*`                                             | API / internal  | Per route   | `noindex, nofollow` | —                           | —                                  | No         | JSON API / 404 JSON               |
| `/health`, `/ready`                                                 | Operational     | `200`/`503` | `noindex, nofollow` | —                           | —                                  | No         | JSON                              |
| `/docs*`, `/openapi.json`                                           | API docs        | Per config  | `noindex, nofollow` | —                           | —                                  | No         | Swagger UI / OpenAPI JSON         |
| `/seo/*`                                                            | Internal guard  | `404`       | `noindex, nofollow` | —                           | —                                  | No         | JSON 404 (never exposed directly) |
| `/privacy`, `/terms`, `/contact`                                    | `unknown`       | **`404`**   | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html` (Not Found UI)  |
| `/index.html`, `/does-not-exist`, unknown paths                     | `unknown`       | **`404`**   | `noindex, nofollow` | `noindex, nofollow`         | _(none)_                           | No         | `dist/index.html` (Not Found UI)  |
| Missing assets (`/assets/x.js`, `*.map`)                            | Missing asset   | `404`       | `noindex, nofollow` | —                           | —                                  | No         | JSON 404                          |

## 3. Why `robots.txt` Does Not Disallow `/app/` or `/settings/`

In production, `robots.txt` outputs:

```text
User-agent: *
Allow: /
Sitemap: https://savedue.online/sitemap.xml
```

Two deliberate reasons follow Google Search Central guidance and security hygiene:

1. **Reliable `noindex` discovery:** Blocking a URL in `robots.txt` prevents crawlers from reading its `X-Robots-Tag: noindex, nofollow` header and `<meta name="robots" content="noindex, nofollow">` tag. Allowing crawling ensures any externally linked private/auth URL is explicitly excluded rather than indexed as "Indexed, though blocked by robots.txt".
2. **No route enumeration leakage:** Internal route names such as `/internal/` and `/app/owner` are not advertised inside a public file.
