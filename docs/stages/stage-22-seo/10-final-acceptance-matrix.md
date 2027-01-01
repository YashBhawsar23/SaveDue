# Stage 22 — Final Acceptance Matrix

| Requirement / Control                                                        | Status             | Evidence / Notes                                                                 |
| ---------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| Centralised indexing policy (`/` & `/extension` only)                        | **PASS**           | `packages/shared/src/seo.ts`, `seo.test.ts` (6/6)                                |
| Page-specific `<title>`, description, canonical, OG, Twitter tags            | **PASS**           | `seo.ts`, `seo-head.ts`, `stage22-seo.spec.ts` (2/2)                             |
| Build-time prerendered HTML reusing real React components                    | **PASS**           | `scripts/prerender-seo.mjs`, `dist/seo/home.html`, `dist/seo/extension.html`     |
| Full semantic HTML & styling with JavaScript disabled                        | **PASS**           | `stage22-seo.spec.ts`, `screenshots/home-no-js-1280.png`                         |
| JSON-LD structured data (`WebSite`, `WebApplication`, `SoftwareApplication`) | **PASS**           | `seo.ts`, XSS-safe `safeJsonLdStringify()`, valid JSON in Chromium               |
| Dynamic `/robots.txt` & `/sitemap.xml` (`GET` & `HEAD`, exact MIME)          | **PASS**           | `apps/api/src/static-web.ts`, `stage22-seo.test.ts` (2/2)                        |
| Non-production / non-canonical origin indexing blocked                       | **PASS**           | `isProductionCanonicalEnvironment()`, `stage22-seo.test.ts` (Render origin test) |
| Host-header spoofing immunity                                                | **PASS**           | Hardcoded `CANONICAL_SITE_ORIGIN`, tested with `Host: evil.example.invalid`      |
| Genuine HTTP `404` + `noindex` on unknown/removed routes                     | **PASS**           | `/privacy`, `/terms`, `/contact`, `/does-not-exist` return `404` + `noindex`     |
| `/extension/` `301` redirect to `/extension`                                 | **PASS**           | `static-web.ts`, `stage22-seo.test.ts`                                           |
| `X-Robots-Tag: noindex, nofollow` on API/internal/ops/docs/offline           | **PASS**           | `apps/api/src/app.ts`, `stage22-seo.test.ts`                                     |
| Branded `1200×630` `/og-image.png`, `/favicon.svg`, `/favicon.ico`           | **PASS**           | Assets present, served with exact MIME types                                     |
| Strict CSP preserved (`script-src 'self'`, `style-src 'self'`)               | **PASS**           | 0 CSP violations in Chromium; 4 inline styles in `HeroSection.tsx` removed       |
| Client-side SPA `<head>` sync with zero duplicate/stale tags                 | **PASS**           | `apps/web/src/lib/seo-head.ts`, `apps/web/src/seo.test.tsx` (2/2)                |
| Accessibility (axe-core) & 6-viewport responsive checks                      | **PASS**           | 0 axe violations, <= 1px overflow at `320`–`1440px` on `/` & `/extension`        |
| Full lint, typecheck, build, extension package, unit, integration            | **PASS**           | 75/75 unit (552/552), 24/24 integration (130/130), `0` audit vulns               |
| Existing E2E regressions (`stage13-1`, `stage19-1-pwa`, others)              | **PASS**           | 19/21 initial + 3/3 targeted re-run after `stage13-1` title update               |
| No new dependencies, DB migrations, analytics, cookies, or trackers          | **PASS**           | `package-lock.json` and `migrations/` untouched                                  |
| `README.md` structure & PWA natural waiting SW lifecycle preserved           | **PASS**           | `README.md` untouched; `sw.js` allowlist untouched                               |
| Google Search Console DNS TXT runbook documented (no fabricated token)       | **PASS**           | `04-google-search-console-runbook.md`                                            |
| `www.savedue.online` DNS/TLS redirect configured & verified                  | **NOT VERIFIED**   | External Hostinger/Render action pending owner                                   |
| Render `APP_PUBLIC_ORIGIN=https://savedue.online` verified live              | **NOT VERIFIED**   | External Render dashboard action pending owner                                   |
| Live GSC verification, sitemap submission, & Rich Results Test               | **NOT VERIFIED**   | Pending merge, production deploy, and owner DNS TXT entry                        |
| Live social debugger previews (LinkedIn, X, WhatsApp)                        | **NOT VERIFIED**   | Pending production deploy                                                        |
| Paid prerendering SaaS / Next.js migration / third-party analytics           | **NOT APPLICABLE** | Explicitly excluded by ₹0/\$0 and privacy constraints                            |
