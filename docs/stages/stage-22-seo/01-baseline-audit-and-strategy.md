# Stage 22 — Baseline Audit and SEO Strategy

## 1. Objective

Improve SaveDue's organic search discoverability, social link previews, crawlability, and HTTP status integrity for the public production domain (`https://savedue.online`) while preserving its zero-cost architecture, strict security headers, privacy-first stance, PWA update lifecycle, and visual design system.

## 2. Read-Only Live Baseline Audit (Pre-Stage 22)

Prior to implementation, read-only HTTP checks against `https://savedue.online` and `https://savedue-private-beta.onrender.com` established the following baseline:

| URL                                          | Status | Content-Type               | Size / Notes                                                                                                                                                           |
| -------------------------------------------- | ------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://savedue.online/`                    | `200`  | `text/html; charset=utf-8` | `1,697` B empty SPA shell (`<div id="root"></div>`); no canonical, OG, Twitter, JSON-LD, robots                                                                        |
| `https://savedue.online/extension`           | `200`  | `text/html; charset=utf-8` | Identical `1,697` B empty SPA shell                                                                                                                                    |
| `https://savedue.online/robots.txt`          | `404`  | `application/json`         | Missing                                                                                                                                                                |
| `https://savedue.online/sitemap.xml`         | `404`  | `application/json`         | Missing                                                                                                                                                                |
| `https://savedue-private-beta.onrender.com/` | `200`  | `text/html; charset=utf-8` | Identical `1,697` B shell with **no** `X-Robots-Tag: noindex` and **no** canonical                                                                                     |
| `https://www.savedue.online/`                | Error  | —                          | TLS / PowerShell client request error (`Operation is not valid due to the current state of the object.`); requires Hostinger DNS & Render custom-domain redirect check |

Missing static discoverability assets before Stage 22:

- No `/robots.txt`
- No `/sitemap.xml`
- No `/favicon.svg` or `/favicon.ico` (only `/icons/icon-192.png`, `/icons/icon-512.png`, and `/icons/apple-touch-icon.png`)
- No `/og-image.png` social preview image

## 3. Architectural Strategy

### Chosen Approach: Build-Time Prerendering + Fastify Route-Aware Delivery

- **Single source of truth:** `packages/shared/src/seo.ts` defines the canonical origin (`https://savedue.online`), indexing policy, route metadata, JSON-LD builders, XML sitemap generator, and `robots.txt` generator.
- **Zero-duplication prerendering:** `scripts/prerender-seo.mjs` invokes Vite SSR (`configFile: false`) on `apps/web/src/prerender-entry.tsx` to render the real production `HomePage` and `ExtensionGuidePage` components via `react-dom/server` `renderToString` into `apps/web/dist/seo/home.html` and `apps/web/dist/seo/extension.html`.
- **Route-aware static delivery:** `apps/api/src/static-web.ts` serves prerendered HTML for `/` and `/extension`, dynamic `/robots.txt` and `/sitemap.xml`, `301` redirect `/extension/` → `/extension`, HTTP `200` + `X-Robots-Tag: noindex, nofollow` for known private/auth SPA routes, and genuine HTTP `404` + `X-Robots-Tag: noindex, nofollow` for unknown and previously removed routes (eliminating soft-404s).
- **Hydration safety:** `apps/web/src/main.tsx` retains `createRoot()` rather than `hydrateRoot()` so build-time UTC / desktop `HeroSection` prerendered HTML never emits React hydration mismatch warnings for visitors in different timezones or mobile viewports, while non-JS crawlers receive full semantic HTML immediately.
- **Client-side `<head>` sync:** `apps/web/src/lib/seo-head.ts` keeps `<title>`, meta description, robots, canonical, Open Graph, Twitter/X cards, and JSON-LD strictly synchronised during SPA navigation with zero duplicate or stale tags.

### Alternatives Rejected

- **Migrating to Next.js / SSR server:** Rejected — violates the lightweight 512 MB Render memory constraint, adds runtime complexity and attack surface, and is unnecessary for two public marketing/documentation routes.
- **Third-party prerendering SaaS:** Rejected — violates the ₹0/\$0 monthly infrastructure constraint and introduces external dependencies.
- **Separate hand-written static HTML pages:** Rejected — duplicates UI copy/layout and risks cloaking or drift between crawler HTML and user HTML.

## 4. Non-Goals & Scope Boundaries

- No visual redesign of approved pages.
- No new npm dependencies, database migrations, analytics scripts, trackers, or cookies.
- No restoration of previously removed `/privacy`, `/terms`, or `/contact` routes.
- No changes to authentication, password policy, RLS, Quick Save, AI enrichment, transactional emails, PWA natural waiting service worker lifecycle, or browser extension packaging.
- No edits to Hostinger DNS, Render environment variables, Google Search Console, or production database during this stage.
