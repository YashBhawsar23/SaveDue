# Stage 22 — Known Limitations and Pending External Actions

## 1. External Actions Required After Review & Merge

These steps require owner access to external dashboards and were intentionally **not** performed during local Stage 22 implementation:

| Action                                                                    | Owner Location                        | Status      | Notes                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------- | ----------- | -------------------------------------------------------------------------------------- |
| Verify `NODE_ENV=production` & `APP_PUBLIC_ORIGIN=https://savedue.online` | Render service settings               | **Pending** | Required for `/robots.txt` to allow crawling and omit non-prod `X-Robots-Tag: noindex` |
| Fix / verify `https://www.savedue.online` DNS & TLS redirect to apex      | Hostinger DNS + Render Custom Domains | **Pending** | Baseline check hit a TLS/client error on `www.savedue.online`                          |
| Merge `feature-testing` → `main` & deploy                                 | GitHub / Render                       | **Pending** | Awaiting independent review and owner authorisation                                    |
| Verify `savedue.online` Domain property via DNS TXT                       | Google Search Console + Hostinger     | **Pending** | Copy real TXT token from GSC; never remove it after verification                       |
| Submit `https://savedue.online/sitemap.xml`                               | Google Search Console                 | **Pending** | Expect 2 discovered pages (`/` and `/extension`)                                       |
| Inspect & request indexing for `/` and `/extension`                       | Google Search Console                 | **Pending** | Confirm live rendered HTML, canonicals, and JSON-LD validity                           |
| Run Rich Results Test & social card debuggers                             | Google / LinkedIn / X / WhatsApp      | **Pending** | Only testable against the live deployed domain                                         |

## 2. Intentional Limitations & Trade-Offs

- **Build-time footer copyright year in prerendered HTML:** The prerendered HTML embeds `new Date().getFullYear()` evaluated at build time (e.g., `2027` during local verification). Once client JavaScript runs, `new Date().getFullYear()` renders the visitor's live year.
- **No `hydrateRoot()`:** `apps/web/src/main.tsx` intentionally keeps `createRoot()` so differences between build-time UTC / desktop `HeroSection` state and a visitor's local timezone or mobile viewport never trigger React hydration mismatch warnings.
- **Build-time `<meta name="robots" content="index, follow">` on prerendered files:** On non-production or non-canonical origins (such as `savedue-private-beta.onrender.com`), indexing is still blocked by **both** `robots.txt` (`Disallow: /`) and the HTTP response header `X-Robots-Tag: noindex, nofollow`, which takes precedence over the HTML meta tag.
- **No public legal/contact pages:** `/privacy`, `/terms`, and `/contact` were intentionally not recreated and now return genuine HTTP `404` with `X-Robots-Tag: noindex, nofollow`.
- **Natural indexing latency:** Submitting the sitemap and requesting indexing does not guarantee immediate ranking; Google typically takes days to weeks to crawl and evaluate a new domain.
- **Browser extension download:** `/extension` remains an indexable informational guide with no unapproved public ZIP download link.
