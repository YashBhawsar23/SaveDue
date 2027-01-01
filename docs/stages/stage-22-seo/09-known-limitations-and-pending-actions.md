# Stage 22 / 22-R — Known Limitations and Pending External Actions

## 1. External Actions Required After Review & Merge

These steps require owner access to external dashboards and were intentionally **not** performed during Stage 22 / 22-R:

| Action                                                                            | Owner Location                        | Status      | Notes                                                                                    |
| --------------------------------------------------------------------------------- | ------------------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| Confirm `NODE_ENV=production` & `APP_PUBLIC_ORIGIN=https://savedue.online`        | Render service settings               | **Pending** | Required for `canonical_production` mode and fail-closed prerender validation on startup |
| Verify `https://www.savedue.online/` DNS, TLS & `301` redirect to apex            | Hostinger DNS + Render Custom Domains | **Pending** | Baseline read-only check hit a TLS/client error on `www.savedue.online`                  |
| Merge `feature-testing` → `main` & deploy                                         | GitHub / Render                       | **Pending** | Awaiting independent review of Stage 22-R and owner approval                             |
| Verify `savedue.online` Domain property via real DNS TXT record                   | Google Search Console + Hostinger     | **Pending** | Copy real TXT value from GSC; keep permanently                                           |
| Submit `https://savedue.online/sitemap.xml`                                       | Google Search Console                 | **Pending** | Expect 2 discovered pages (`/` and `/extension`)                                         |
| Inspect & request indexing for `/` and `/extension`                               | Google Search Console                 | **Pending** | Confirm live canonicals, rendered HTML, and structured data                              |
| Verify `savedue-private-beta.onrender.com` serves `noindex` & `sitemap.xml` `404` | Post-deploy `curl` check              | **Pending** | Confirm live Render edge forwards expected `Host` header to container                    |
| Run Rich Results Test & social card debuggers (LinkedIn, X, WhatsApp)             | External validators                   | **Pending** | Only testable against the live deployed domain                                           |

## 2. Intentional Limitations & Known Items

- **Build-time copyright year in prerendered HTML:** For JavaScript-disabled visitors, the prerendered footer displays `new Date().getFullYear()` evaluated at build time (e.g., `2027` in the local build environment). Once JavaScript runs, the existing dynamic client-side `new Date().getFullYear()` renders the visitor's live calendar year.
- **No `hydrateRoot()`:** `apps/web/src/main.tsx` intentionally keeps `createRoot()`, verified with **0.00 px `<h1>` shift and CLS = 0** on `/`.
- **Pre-existing `/extension` lazy-route CLS:** Baseline (`c0f48e6`) and Stage 22-R share identical CLS (`0.465` desktop / `0.827` mobile) on `/extension` because `ExtensionGuidePage` is lazily loaded. Left unchanged to stay within Stage 22-R scope; can be addressed in a targeted frontend pass if desired.
- **Local lab metrics vs. field data:** Lighthouse CLI score and real-user Core Web Vitals (including INP) are `NOT VERIFIED` locally.
- **No public legal/contact pages:** `/privacy`, `/terms`, and `/contact` remain intentionally absent and return genuine HTTP `404` + `noindex, nofollow`.
- **Implementation verification != Google indexing:** Passing local checks does not mean Google has crawled or indexed `savedue.online`.
