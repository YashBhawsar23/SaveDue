# Stage 22 / 22-R — Metadata, Sitemap, Robots, and Structured Data

## 1. Per-Page Metadata

### Homepage (`/`)

- **Title:** `SaveDue – Bookmark Manager with Notes & Reminders`
- **Meta Description:** `Save useful links, organise bookmarks, add private notes and set revisit reminders. Discover a smarter way to manage links with optional AI assistance.`
- **Robots:** `index, follow` on canonical `savedue.online`; `noindex, nofollow` on all other hosts/environments
- **Canonical:** `https://savedue.online/`
- **Language / Locale:** `<html lang="en-GB">`, `og:locale="en_GB"`
- **Open Graph:** `og:type="website"`, `og:site_name="SaveDue"`, `og:title`, `og:description`, `og:url`, `og:image="https://savedue.online/og-image.png"`, `og:image:width="1200"`, `og:image:height="630"`, `og:image:alt`
- **Twitter/X:** `twitter:card="summary_large_image"`, `twitter:title`, `twitter:description`, `twitter:image`, `twitter:image:alt`

### Browser Extension Guide (`/extension`)

- **Title:** `SaveDue Browser Extension Guide – Manual Setup for Chrome, Edge & Brave`
- **Meta Description:** `Learn how SaveDue's lightweight Manifest V3 browser extension works and how to install it manually when a release package is approved. Capture links with notes and revisit reminders.`
- **Accuracy note:** Explicitly describes the page as a manual setup guide and does **not** imply that an unapproved public download link is available.
- **Robots:** `index, follow` on canonical `savedue.online`; `noindex, nofollow` on all other hosts/environments
- **Canonical:** `https://savedue.online/extension`

### Fallback SPA Shell (`apps/web/index.html`)

Uses neutral, non-indexable defaults so no private, auth, or unknown route ever inherits homepage metadata or canonical tags before client JS executes:

- `<title>SaveDue</title>`
- `<meta name="description" content="SaveDue personal bookmark manager." />`
- `<meta name="robots" content="noindex, nofollow" />`
- No `<link rel="canonical">`, no Open Graph/Twitter tags, no JSON-LD.

## 2. JSON-LD Structured Data

All JSON-LD blocks are serialised with `safeJsonLdStringify()` (escaping `<`, `>`, `&`, `\u2028`, `\u2029`) and tagged with `data-sd-seo="jsonld"`.

- **`/` (`@graph`):** `WebSite` + `WebApplication` (`applicationCategory: "UtilitiesApplication"`, `operatingSystem: "All"`, `browserRequirements: "Requires JavaScript"`, `image: "https://savedue.online/og-image.png"`).
- **`/extension`:** `SoftwareApplication` (`name: "SaveDue Browser Extension"`, `applicationCategory: "BrowserApplication"`, `operatingSystem: "Desktop Chromium (Google Chrome, Microsoft Edge, Brave)"`, `softwareVersion: "1.0.0"`, `image: "https://savedue.online/og-image.png"`).

No fabricated ratings, reviews, pricing, user statistics, or unapproved `downloadUrl` properties are included (verified by unit tests in `packages/shared/src/seo.test.ts`).

## 3. Fail-Closed Prerender Artifact Validation (`FIX-S22R-03`)

`validatePrerenderedRouteHtml(routePath, html)` in `packages/shared/src/seo.ts` enforces that each mandatory artifact (`seo/home.html`, `seo/extension.html`) is non-empty and contains:

- Exact expected `<title>`, meta description, `<link rel="canonical">`, and `<meta name="robots" content="index, follow" />`
- No unexpected `noindex` directive
- `<script type="application/ld+json" data-sd-seo="jsonld">`
- Non-empty `<div id="root">` containing an `<h1>` element

Validation runs in **both** places:

1. **Build time (`scripts/prerender-seo.mjs`):** Validates before and after writing each artifact; exits non-zero on failure. Render's `buildCommand` (`npm ci --include=dev && npm run build`) executes this automatically.
2. **Startup time (`apps/api/src/static-web.ts`):** Enabled by default whenever `NODE_ENV=production` and `APP_PUBLIC_ORIGIN=https://savedue.online` (or explicitly via `requirePrerenderedSeo: true`). Missing, empty, or malformed artifacts abort startup with a clear error rather than silently serving a `noindex` SPA shell.

## 4. XML Sitemap & `robots.txt`

- **`/sitemap.xml`:** Served strictly on `canonical_production` (`200`, `application/xml; charset=utf-8`), listing only `https://savedue.online/` and `https://savedue.online/extension` without fabricated `<lastmod>`, `<priority>`, or `<changefreq>`. Returns `404` + `X-Robots-Tag: noindex, nofollow` on non-canonical hosts and non-production environments.
- **`/robots.txt`:** `canonical_production` (`Allow: /` + `Sitemap:`), `non_canonical_production_host` (`Allow: /`, no `Sitemap:`, `X-Robots-Tag: noindex, nofollow`), `non_production` (`Disallow: /`, no `Sitemap:`, `X-Robots-Tag: noindex, nofollow`).
