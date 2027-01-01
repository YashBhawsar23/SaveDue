# Stage 22 — Metadata, Sitemap, Robots, and Structured Data

## 1. Per-Page Metadata

### Homepage (`/`)

- **Title:** `SaveDue – Bookmark Manager with Notes & Reminders`
- **Meta Description:** `Save useful links, organise bookmarks, add private notes and set revisit reminders. Discover a smarter way to manage links with optional AI assistance.`
- **Robots:** `index, follow`
- **Canonical:** `https://savedue.online/`
- **Language / Locale:** `<html lang="en-GB">`, `og:locale="en_GB"`
- **Open Graph:** `og:type="website"`, `og:site_name="SaveDue"`, `og:title`, `og:description`, `og:url="https://savedue.online/"`, `og:image="https://savedue.online/og-image.png"`, `og:image:width="1200"`, `og:image:height="630"`, `og:image:alt`
- **Twitter/X:** `twitter:card="summary_large_image"`, `twitter:title`, `twitter:description`, `twitter:image`, `twitter:image:alt`

### Browser Extension Guide (`/extension`)

- **Title:** `SaveDue Browser Extension – Save Links from Chrome, Edge & Brave`
- **Meta Description:** `Install the lightweight SaveDue Manifest V3 browser extension to capture webpages and hyperlinks directly into your personal library with notes and revisit reminders.`
- **Robots:** `index, follow`
- **Canonical:** `https://savedue.online/extension`
- **Open Graph / Twitter/X:** Complete matching tags using the shared `1200×630` `/og-image.png`.

### Fallback SPA Shell (`apps/web/index.html`)

Uses neutral, non-indexable defaults so no private, auth, or unknown route ever inherits homepage metadata or canonical tags before client JS executes:

- `<title>SaveDue</title>`
- `<meta name="description" content="SaveDue personal bookmark manager." />`
- `<meta name="robots" content="noindex, nofollow" />`
- No `<link rel="canonical">`, no Open Graph/Twitter tags, no JSON-LD.

## 2. JSON-LD Structured Data

All JSON-LD blocks are serialised with `safeJsonLdStringify()` (escaping `<`, `>`, `&`, `\u2028`, `\u2029`) and tagged with `data-sd-seo="jsonld"` so `applyDocumentSeo()` updates or removes them cleanly on SPA navigation.

- **`/` (`@graph`):**
  - `WebSite` (`@id: https://savedue.online/#website`, `name`, `url`, `inLanguage: "en-GB"`, `description`)
  - `WebApplication` (`@id: https://savedue.online/#application`, `applicationCategory: "UtilitiesApplication"`, `operatingSystem: "All"`, `browserRequirements: "Requires JavaScript"`, `image: "https://savedue.online/og-image.png"`)
- **`/extension`:**
  - `SoftwareApplication` (`@id: https://savedue.online/extension#software`, `name: "SaveDue Browser Extension"`, `url: "https://savedue.online/extension"`, `applicationCategory: "BrowserApplication"`, `operatingSystem: "Desktop Chromium (Google Chrome, Microsoft Edge, Brave)"`, `softwareVersion: "1.0.0"`, `image: "https://savedue.online/og-image.png"`)

No fabricated ratings, reviews, pricing claims, user counts, or personal data are included.

## 3. XML Sitemap (`/sitemap.xml`)

Content-Type: `application/xml; charset=utf-8` (supports `GET` and `HEAD`; `Cache-Control: public, max-age=3600` in production canonical mode, `no-cache` + `X-Robots-Tag: noindex, nofollow` otherwise).

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://savedue.online/</loc>
  </url>
  <url>
    <loc>https://savedue.online/extension</loc>
  </url>
</urlset>
```

Fabricated `<lastmod>`, `<priority>`, and `<changefreq>` elements are deliberately omitted.

## 4. `robots.txt` (`/robots.txt`)

Content-Type: `text/plain; charset=utf-8` (supports `GET` and `HEAD`).

**Production (`NODE_ENV=production` & `APP_PUBLIC_ORIGIN=https://savedue.online`):**

```text
User-agent: *
Allow: /
Sitemap: https://savedue.online/sitemap.xml
```

**All non-production / non-canonical origins:**

```text
User-agent: *
Disallow: /
```

## 5. Client-Side Navigation Synchronisation

`apps/web/src/lib/seo-head.ts` (`applyDocumentSeo(pathname)`) is called from `apps/web/src/App.tsx` on route changes and ensures:

- Exactly one `<link rel="canonical">` on indexable routes, zero on non-indexable/unknown routes.
- Exactly one `<script type="application/ld+json" data-sd-seo="jsonld">` on indexable routes, zero on non-indexable/unknown routes.
- Open Graph and Twitter/X tags are updated in place on indexable routes and removed completely when navigating to private/auth/unknown routes.
- Any pre-existing duplicate canonical or JSON-LD tags are deduplicated.
