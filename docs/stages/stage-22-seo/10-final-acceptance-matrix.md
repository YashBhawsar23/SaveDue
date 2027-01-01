# Stage 22 / 22-R — Final Acceptance Matrix

| Requirement / Control                                                           | Status             | Evidence / Notes                                                                                    |
| ------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------- |
| `FIX-S22R-01`: Canonical-host indexing gate (`Host: savedue.online` only)       | **PASS**           | `resolveRequestIndexingMode()`, `stage22-seo.test.ts` (3/3), `stage22-seo.spec.ts` (3/3)            |
| `FIX-S22R-01`: Legacy Render host & spoofed `X-Forwarded-Host` forced `noindex` | **PASS**           | `noindex, nofollow` header + HTML meta + `robots.txt` `Allow: /` (no sitemap) + `sitemap.xml` `404` |
| `FIX-S22R-01`: `trustProxy` stays `false`; no Host-derived canonicals/redirects | **PASS**           | `apps/api/src/app.ts`, hardcoded `CANONICAL_SITE_ORIGIN`                                            |
| `FIX-S22R-02`: Exact route matching 1:1 with server & React router              | **PASS**           | `stripSeoQueryAndHash()`, `/extension//` & `//` return `404` + React `Not found` UI                 |
| `FIX-S22R-02`: `/extension/` `301` preserves safe query strings                 | **PASS**           | Tested `/extension/?utm_source=docs&ref=guide` → `301 /extension?utm_source=docs&ref=guide`         |
| `FIX-S22R-02`: Auth/reset/verify/capture/unsubscribe tokens untouched           | **PASS**           | `stage22-seo.test.ts` & `auth.spec.ts`                                                              |
| `FIX-S22R-03`: Build-time & startup fail-closed prerender validation            | **PASS**           | `validatePrerenderedRouteHtml()`, negative tests for missing/empty/corrupt artifacts                |
| `FIX-S22R-03`: Render `buildCommand` runs `npm run build` + prerender           | **PASS**           | `render.yaml` (`npm ci --include=dev && npm run build`)                                             |
| `FIX-S22R-04`: Deterministic Build C failed-install PWA wait                    | **PASS**           | `updatefound` + `statechange === "redundant"`; **3/3 repeat runs + full 22/22 E2E**                 |
| `FIX-S22R-05`: 3-run desktop/mobile before-and-after lab perf comparison        | **PASS**           | `/` mobile FCP/LCP `2,944 ms → 1,728 ms`, CLS `0`, `0.00 px` `<h1>` shift                           |
| `FIX-S22R-05`: Lighthouse CLI score & real-user INP/CrUX field data             | **NOT VERIFIED**   | Lighthouse CLI not installed; field data unavailable prior to live traffic                          |
| Extension metadata accurately describes manual setup (no unapproved link)       | **PASS**           | `seo.ts`, `seo.test.ts` (`downloadUrl`/ratings/reviews/prices absent)                               |
| Branded `1200×630` `/og-image.png`, `/favicon.svg`, `/favicon.ico`              | **PASS**           | Preserved & served with exact MIME types                                                            |
| Strict CSP preserved (`script-src 'self'`, `style-src 'self'`)                  | **PASS**           | `0` CSP violations in Chromium; pastel hero badges intact with JS disabled                          |
| Client-side `<head>` sync (zero duplicates; non-canonical hosts `noindex`)      | **PASS**           | `apps/web/src/seo.test.tsx` (3/3)                                                                   |
| Full Prettier, ESLint, typecheck, build, extension package, audit, diff         | **PASS**           | All passed cleanly; `found 0 vulnerabilities`                                                       |
| Full unit & component suite                                                     | **PASS**           | **75/75 test files, 555/555 tests** (`--maxWorkers=1`)                                              |
| Full PostgreSQL integration suite                                               | **PASS**           | **24/24 test files, 130/130 tests**                                                                 |
| Complete Playwright E2E suite (single uninterrupted run)                        | **PASS**           | **22/22 tests passed** (`6.9m`)                                                                     |
| Dynamic client copyright year preserved; build-time no-JS note documented       | **PASS**           | `09-known-limitations-and-pending-actions.md`                                                       |
| Pre-existing `/extension` lazy-route CLS documented                             | **PARTIAL**        | Unchanged from baseline (`0.465` desktop / `0.827` mobile); deferred out of Stage 22-R scope        |
| No new deps, DB migrations, analytics, cookies, trackers, or `README` edits     | **PASS**           | `package-lock.json`, `migrations/`, `README.md` untouched                                           |
| `www.savedue.online` DNS/TLS redirect verified live                             | **NOT VERIFIED**   | Pending owner Hostinger/Render check                                                                |
| Render env vars & legacy Render host header forwarding verified live            | **NOT VERIFIED**   | Pending deploy & post-deploy `curl` checks                                                          |
| Live Google Search Console verification, sitemap submission, & indexing         | **NOT VERIFIED**   | Pending merge, deploy, and owner DNS TXT setup                                                      |
| Live social debugger previews (LinkedIn, X, WhatsApp)                           | **NOT VERIFIED**   | Pending production deploy                                                                           |
| Paid prerendering SaaS / Next.js migration / third-party analytics              | **NOT APPLICABLE** | Excluded by ₹0/\$0 and privacy constraints                                                          |
